import { useEffect, useState, type ComponentProps } from 'react';
import { ArrowLeft, GitPullRequest, Plus, RotateCw, Settings2 } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { IconButton } from './IconButton';
import { GitHubSettings } from './GitHubSettings';
import { CollaborationBusy } from './CollaborationWorkspace';
import { GitHubWorkspace } from './GitHubWorkspace';
import { GitLabSettings } from './GitLabSettings';
import { GitLabWorkspace } from './GitLabWorkspace';
import { gitHubError, githubTranslate } from './github-workspace-ui';
import type { DesktopBridge } from './contracts';
import type { GitHubScope } from './github-contract';
import './collaboration.css';

type Provider = 'github' | 'gitlab';
const platforms = { github: 'GitHub', gitlab: 'GitLab' };
type Destination = { provider: Provider; name: string; repository: string; origin: string };
const identity = ({ provider, name, origin, repository }: Destination) => JSON.stringify([provider, name, origin, repository]);

export function IntegrationSettings({ bridge, initial, language, onChanged, status }:
  Omit<ComponentProps<typeof GitHubSettings>, 'bridge' | 'status'> & {
    bridge: DesktopBridge; initial: Provider; status?: ComponentProps<typeof GitHubSettings>['status'];
  }) {
  const [provider, setProvider] = useState(initial);
  const t = githubTranslate(language);
  return <div className="github-stack">
    <div className="workbench-segmented github-auth-method" role="group" aria-label={t('代码托管', 'Code hosting')}>
      {(['github', 'gitlab'] as const).map(id => <button type="button" key={id}
        aria-pressed={id === provider} onClick={() => setProvider(id)}>{platforms[id]}</button>)}
    </div>
    {provider === 'gitlab' ? <div data-settings-anchor="gitlab-accounts">
      <GitLabSettings bridge={bridge} language={language} onChanged={() => void onChanged().catch(() => {})}/>
    </div> : status ? <GitHubSettings bridge={bridge} language={language} onChanged={onChanged} status={status}/>
      : <button type="button" onClick={() => void onChanged().catch(() => {})}>{t('重新读取 GitHub 账户', 'Reload GitHub accounts')}</button>}
  </div>;
}

async function discover(bridge: DesktopBridge, scope: GitHubScope) {
  const [hub, lab] = await Promise.allSettled([bridge.githubStatus(scope), bridge.gitlabStatus(scope)]);
  const destinations: Destination[] = [];
  if (hub.status === 'fulfilled') for (const { name, repository } of hub.value.remotes)
    destinations.push({ provider: 'github', origin: 'https://github.com', name, repository });
  if (lab.status === 'fulfilled') for (const remote of lab.value.remotes)
    destinations.push({ ...remote, provider: 'gitlab' });
  const failed = [hub.status === 'rejected' && 'GitHub', lab.status === 'rejected' && 'GitLab'].filter(Boolean);
  const sessionChanged = [hub, lab].some(result => result.status === 'rejected'
    && /(?:^|:)\s*SESSION_CHANGED\b/u.test(String(result.reason)));
  return { destinations, failed, sessionChanged };
}

type Props = Omit<ComponentProps<typeof GitHubWorkspace>, 'bridge' | 'onSettings'> & {
  bridge: DesktopBridge; projects: { path: string; label: string }[]; revision: number;
  onProject(path: string): void;
  busy: boolean;
  onBusy(busy: boolean): void;
  onProvider(provider?: Provider): void;
  onSettings(provider: Provider): void;
};

export function Collaboration({ bridge, projects, target, language, revision, busy, onBusy, onProject, onProvider, onSettings, onClose, resolvePullTemplate }: Props) {
  const t = githubTranslate(language);
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<string>();
  const [setup, setSetup] = useState<string>();
  const [result, setResult] = useState<Awaited<ReturnType<typeof discover>>>();
  const workspace = projects.find(p => p.path === target.scope.workspace)?.path ?? '';
  const { sessionId, remote } = target.scope;
  useEffect(() => {
    let live = true;
    setResult(undefined);
    if (workspace) void discover(bridge, { workspace, sessionId }).then(next => { if (live) setResult(next); });
    return () => { live = false; };
  }, [bridge, workspace, sessionId, revision, refresh]);
  const options = result?.destinations ?? [];
  // A workbench deep link must never open the same PR number on another remote.
  const linked = options.filter(d => d.provider === 'github' && (!remote || d.name === remote));
  const automatic = remote || target.pull ? linked : result?.failed.length ? [] : options;
  const current = !workspace ? undefined : (selection === undefined
    ? automatic.length === 1 ? automatic[0] : undefined
    : options.find(d => identity(d) === selection));
  const canSetup = Boolean(workspace && result && !result.failed.includes('GitHub') && !remote && !target.pull
    && !options.some(destination => destination.provider === 'github'));
  const settingUp = canSetup && setup === JSON.stringify([workspace, sessionId]);
  const chosen = settingUp || current ? { workspace, sessionId, remote: settingUp ? undefined : current?.name } : undefined;
  const provider = settingUp ? 'github' : current ? current.provider : undefined;
  useEffect(() => {
    onProvider(provider);
    return () => onProvider(undefined);
  }, [provider, onProvider]);
  return <CollaborationBusy.Provider value={onBusy}>
    <div className="hosting-bar" role="group" aria-label={t('代码协作', 'Code collaboration')}>
      {!provider && <IconButton title={t('返回会话', 'Back to conversation')} onClick={onClose}><ArrowLeft size={16}/></IconButton>}
      <GitPullRequest size={16} aria-hidden="true"/>
      <DisclosureSelect autoFocus disabled={busy} aria-label={t('协作项目', 'Collaboration project')} value={workspace}
        onChange={event => onProject(event.currentTarget.value)}>
        {!workspace && <option value="" disabled>{t('选择项目', 'Select project')}</option>}
        {projects.map(p => <option key={p.path} value={p.path} title={p.path}>
          {projects.some(other => other.path !== p.path && other.label === p.label) ? p.path : p.label}
        </option>)}
      </DisclosureSelect>
      {!!options.length && workspace && <DisclosureSelect disabled={busy} aria-label={t('代码托管远端', 'Hosting remote')}
        value={current && !settingUp ? identity(current) : ''} onChange={event => { setSetup(undefined); setSelection(event.currentTarget.value); }}>
        {settingUp && current && <option value="" disabled>GitHub</option>}
        {!current && <option value="" disabled>{t('选择远端', 'Select remote')}</option>}
        {options.map(d => <option key={identity(d)} value={identity(d)}>
          {platforms[d.provider]} · {d.name} · {d.origin.slice(8)}/{d.repository}
        </option>)}
      </DisclosureSelect>}
      {canSetup && !settingUp && <IconButton disabled={busy} title={t('新建 GitHub 仓库', 'New GitHub repository')}
        onClick={() => setSetup(JSON.stringify([workspace, sessionId]))}><Plus size={16}/></IconButton>}
      <IconButton disabled={busy} title={t('重新读取远端', 'Reload remotes')} onClick={() => setRefresh(n => n + 1)}><RotateCw size={15}/></IconButton>
    </div>
    {options.length && result?.failed.length && workspace ? <p className="github-error" role="alert">{result.failed.join(' / ')}
      {t('：无法读取项目远端。', ': Could not read project remotes.')}</p> : null}
    {provider && chosen ? provider === 'github'
      ? <GitHubWorkspace key={settingUp ? setup : current && identity(current)} bridge={bridge} language={language} resolvePullTemplate={resolvePullTemplate}
          target={{ ...target, scope: chosen, pull: !settingUp && (selection === undefined || target.pull && 'create' in target.pull) ? target.pull : undefined }}
          onSettings={() => onSettings('github')} onClose={onClose}/>
      : <GitLabWorkspace key={current && identity(current)} bridge={bridge} language={language} scope={chosen}
          onSettings={() => onSettings('gitlab')} onClose={onClose}/>
      : <section className="hosting-empty">
        <h1>{t('代码协作', 'Code collaboration')}</h1>
        <p role="status">{!projects.length ? t('尚未添加项目', 'No projects added')
          : !workspace ? t('选择一个项目', 'Select a project')
          : !result ? t('正在读取远端…', 'Reading remotes…')
          : options.length ? t('选择要打开的远端', 'Select a remote to open')
          : result.sessionChanged ? gitHubError('SESSION_CHANGED', t)
          : result.failed.length ? result.failed.join(' / ') + t('：无法读取项目远端。', ': Could not read project remotes.')
          : t('未找到 GitHub 或已知 GitLab 实例的远端。', 'No remote found for GitHub or a known GitLab instance.')}</p>
        {result?.failed.length && !options.length ? <button className="github-button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>
          <RotateCw size={15}/>{t('重试', 'Retry')}</button> : <div className="github-row">{(['github', 'gitlab'] as const).map(id =>
          <button key={id} className="github-button" type="button" onClick={() => onSettings(id)}>
            <Settings2 size={15}/>{platforms[id]} {t('设置', 'settings')}
          </button>)}</div>}
      </section>}
  </CollaborationBusy.Provider>;
}
