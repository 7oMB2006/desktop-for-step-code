import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, CircleDot, GitBranch, GitPullRequest, History, RotateCw, Settings2, Tag } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { DisclosureChevron } from './DisclosureChevron';
import type { GitHubBridge, GitHubMutation, GitHubOutcome, GitHubPreview, GitHubScope, GitHubStatus } from './github-contract';
import { GitHubRequiredChecksView, requiredChecksAllowMerge } from './GitHubRequiredChecks';
import { GitHubIssues, GitHubPulls, GitHubReleases, type GitHubFormProps } from './GitHubWorkflow';
import { gitHubError, GitHubFacts, GitHubLink, GitHubMark, githubTranslate, useGitHubRead, type GitHubLanguage, type GitHubTranslate } from './github-workspace-ui';
import './plugin-workspace.css';
import './github-workspace.css';

export interface GitHubWorkspaceTarget {
  scope: GitHubScope;
  workspaceName: string;
  sessionName?: string;
  pull?: { number: number; headSha?: string } | { create: true };
}

export interface GitHubPullTemplate {
  prTitle?: string;
  prBody?: string;
  source?: string;
}

export function GitHubWorkspace({ bridge, target, language, resolvePullTemplate, onClose, onSettings }: {
  bridge: GitHubBridge;
  target: GitHubWorkspaceTarget;
  language: GitHubLanguage;
  resolvePullTemplate?: (inputs: { issueNumber?: number; branch?: string; repository?: string }) => GitHubPullTemplate;
  onClose(): void;
  onSettings(): void;
}) {
  const t = githubTranslate(language);
  const title = useId();
  const close = useRef<HTMLButtonElement>(null);
  const locks = useRef({ identity: false, mutation: false });
  const [remote, setRemote] = useState(target.scope.remote ?? '');
  const [changing, setChanging] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [error, setError] = useState<unknown>();
  const scope = { ...target.scope, remote: remote || undefined };
  const key = JSON.stringify(scope);
  const repository = useGitHubRead(() => bridge.githubStatus(scope), key);
  const status = repository.value;
  const account = status?.connections.find(item => item.id === status.selectedId);
  const accountName = account && [account.label, `@${account.login}`].filter(Boolean).join(' · ');
  const showIdentity = identityOpen || !account || !status?.repository;
  const push = status?.remotes.find(item => item.name === (remote || (status.remotes.length === 1 ? status.remotes[0].name : '')));
  const disconnected = (connectionId?: string) => connectionId && !status?.connections.some(item => item.id === connectionId);
  const disabled = changing || mutating || repository.loading;
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);
  const selectConnection = async (scope: GitHubScope, connectionId: string) => {
    if (locks.current.identity || locks.current.mutation) return;
    locks.current.identity = true; setChanging(true); setError(undefined);
    try { await bridge.githubSelect({ scope, connectionId: connectionId || null }); }
    catch (cause) { setError(cause); }
    finally { locks.current.identity = false; setChanging(false); repository.reload(); }
  };
  return <section className="plugin-workspace github-workspace" aria-label={t('GitHub 工作区', 'GitHub workspace')} aria-busy={disabled}>
    <header className="plugin-workspace-header">
      <button type="button" ref={close} className="icon-button" aria-label={t('关闭 GitHub 工作区', 'Close GitHub workspace')}
        data-tooltip={t('返回工作区', 'Back to workspace')} disabled={changing || mutating} onClick={onClose}><ArrowLeft size={18}/></button>
      <GitHubMark size={22}/>
      <div className="plugin-workspace-identity"><h1>GitHub</h1></div>
      {status?.enabled ? <button type="button" className="git-workbench-location" aria-expanded={showIdentity} aria-controls={title}
        disabled={!account || !status.repository} onClick={() => setIdentityOpen(!identityOpen)}>
        <strong className="github-grow">{status.repository ?? target.workspaceName}</strong>
        <bdi><GitBranch size={13}/> {status.branch ?? status.headSha?.slice(0, 8)}</bdi>
        <span>{accountName ?? t('未选账户', 'No account selected')}</span>
        <DisclosureChevron/>
      </button> : null}
      <button type="button" className="icon-button" title={t('刷新', 'Refresh')} onClick={repository.reload} disabled={disabled}><RotateCw size={15}/></button>
      <button type="button" className="icon-button" title={t('账户设置', 'Account settings')} onClick={onSettings} disabled={changing || mutating}><Settings2 size={16}/></button>
    </header>
    <div className="github-workspace-body">
      {repository.loading && <p className="github-muted" role="status">{t('正在读取 GitHub 工作区…', 'Loading the GitHub workspace…')}</p>}
      {(error !== undefined || repository.error !== undefined) && <p className="github-error" role="alert">{gitHubError(error ?? repository.error, t)}</p>}
      {status && (!status.installed || !status.enabled) && <p role="status">{t('在插件市场安装并在设置中启用 GitHub 插件。', 'Install the GitHub plugin from the marketplace and enable it in Settings.')}</p>}
      {status?.enabled && <>
        <div id={title} hidden={!showIdentity} className="github-stack">
        <strong className="github-text">{target.workspaceName}{target.sessionName ? ` · ${target.sessionName}` : ''}</strong>
        <span className="github-muted github-text">{t('所属项目', 'Project')} · <code>{scope.workspace}</code></span>
        <div className="github-pair github-section">
          <label className="github-field">
            {t('项目默认账户', 'Project default account')}
            <DisclosureSelect value={status.projectConnectionId ?? ''} disabled={disabled || status.storageUnavailable} onChange={event =>
              void selectConnection({ workspace: scope.workspace }, event.currentTarget.value)}>
              <option value="">{t('未选账户', 'No account selected')}</option>
              {disconnected(status.projectConnectionId) && <option value={status.projectConnectionId} disabled>{t('已断开的账户', 'Disconnected account')}</option>}
              {status.connections.map(connection => <option key={connection.id} value={connection.id}>{connection.label} — @{connection.login}</option>)}
            </DisclosureSelect>
          </label>
          {scope.sessionId && <label className="github-field">
            {t('会话账户', 'Conversation account')}
            <DisclosureSelect value={status.sessionConnectionId ?? ''} disabled={disabled || status.storageUnavailable} onChange={event =>
              void selectConnection(scope, event.currentTarget.value)}>
              <option value="">{t('使用项目默认账户', 'Use the project default')}</option>
              {disconnected(status.sessionConnectionId) && <option value={status.sessionConnectionId} disabled>{t('已断开的会话账户', 'Disconnected conversation account')}</option>}
              {status.connections.map(connection => <option key={connection.id} value={connection.id}>{connection.label} — @{connection.login}</option>)}
            </DisclosureSelect>
          </label>}
          {status.remotes.length > 0 && <label className="github-field">
            {t('GitHub 远端', 'GitHub remote')}
            <DisclosureSelect value={remote || (status.remotes.length === 1 ? status.remotes[0].name : '')} disabled={disabled} onChange={event => {
              setRemote(event.currentTarget.value); setError(undefined);
            }}>
              {status.remotes.length > 1 && <option value="">{t('选择远端', 'Select a remote')}</option>}
              {status.remotes.map(remote => <option key={remote.name} value={remote.name}>{remote.name} · {remote.repository}</option>)}
            </DisclosureSelect>
          </label>}
        </div>
        <GitHubFacts values={[
          [t('GitHub API 账户', 'GitHub API account'), accountName ?? t('未选择', 'Unselected')],
          [t('工作台默认署名', 'Workbench default author'), account?.author ? `${account.author.name} · ${account.author.email}`
            : [status.author?.name, status.author?.email].filter(Boolean).join(' · ') || t('未配置', 'Unconfigured')],
          [t('远端推送身份', 'Remote push identity'), status.repository && push?.pushIdentity === 'ssh'
            ? t('SSH · 本机 Git，账户未核实', 'SSH · Local Git, account unverified')
            : status.repository && push?.pushIdentity === 'https'
              ? t('HTTPS · 本机 Git，账户未核实', 'HTTPS · Local Git, account unverified') : t('未确认', 'Unverified')],
          [t('API 目标仓库', 'API target repository'), status.repository ?? t('未选择', 'Unselected')],
          ...(push?.pushRepository ? [[t('Git 推送目标', 'Git push destination'), push.pushRepository] as [string, string]] : []),
        ]}/>
        </div>
        {!account && <p className="github-muted" role="status">{t('请添加并选择 GitHub API 账户。', 'Add and select a GitHub API account.')}</p>}
        {!status.remotes.length && <p className="github-muted" role="status">{t('当前项目未发现 GitHub.com 远端。', 'This project has no GitHub.com remote.')}</p>}
        {status.repository && account && <GitHubRepository key={`${key}:${status.repository}:${account.id}:${account.revision}`} bridge={bridge}
          scope={scope} status={status} language={language} initialPull={target.pull} resolvePullTemplate={resolvePullTemplate}
          onBusy={busy => { locks.current.mutation = busy; setMutating(busy); }}/>}
      </>}
    </div>
  </section>;
}

type WorkTab = 'issues' | 'pulls' | 'releases' | 'activity';

function GitHubRepository({ bridge, scope, status, initialPull, resolvePullTemplate, language, onBusy }: {
  bridge: GitHubBridge;
  scope: GitHubScope;
  status: GitHubStatus;
  initialPull?: GitHubWorkspaceTarget['pull'];
  resolvePullTemplate?: (inputs: { issueNumber?: number; branch?: string; repository?: string }) => GitHubPullTemplate;
  language: GitHubLanguage;
  onBusy(value: boolean): void;
}) {
  const t = githubTranslate(language);
  const lock = useRef(false);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const formFocus = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<WorkTab>(initialPull ? 'pulls' : 'issues');
  const [visitedPulls, setVisitedPulls] = useState(Boolean(initialPull));
  const [issueForPull, setIssueForPull] = useState<number>();
  const [preview, setPreview] = useState<GitHubPreview>();
  const [outcome, setOutcome] = useState<GitHubOutcome>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [readRevision, setReadRevision] = useState(0);
  const receipts = useGitHubRead(() => bridge.githubReceipts(scope), `receipts:${readRevision}`);
  const pending = receipts.value?.filter(item => item.status === 'unknown') ?? [];
  const hasUnknown = pending.length > 0 || outcome?.status === 'unknown';
  const previewAllowed = preview?.kind !== 'pull-merge' || requiredChecksAllowMerge(preview.requiredChecks);
  const run = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); onBusy(true); setError(undefined);
    try { await work(); }
    catch (error) { setError(error); }
    finally { lock.current = false; setBusy(false); onBusy(false); }
  };
  const reload = () => setReadRevision(value => value + 1);
  const prepare = (mutation: GitHubMutation) => {
    if (preview) return;
    formFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void run(async () => {
      setOutcome(undefined);
      setPreview(await bridge.githubPrepare({ scope, mutation }));
    });
  };
  const accept = () => {
    if (!preview || !previewAllowed) return;
    void run(async () => {
      try {
        setOutcome(await bridge.githubConfirm({ id: preview.id }));
      } finally { setPreview(undefined); reload(); }
    });
  };
  const verify = (id: string) => void run(async () => {
    try { setOutcome(await bridge.githubVerify({ id })); }
    finally { reload(); }
  });
  useEffect(() => {
    if (preview) previewTitle.current?.focus();
    else if (formFocus.current?.isConnected) formFocus.current.focus();
  }, [preview]);
  const tabs = [
    ['issues', t('议题', 'Issues'), CircleDot], ['pulls', t('拉取请求', 'Pull requests'), GitPullRequest],
    ['releases', t('发布', 'Releases'), Tag], ['activity', t('操作记录', 'Activity'), History],
  ] as const;
  const form: GitHubFormProps = { bridge, scope, language, prepare, disabled: busy || Boolean(preview), revision: readRevision };
  return <div className="github-repository">
    <nav className="git-workbench-tabs github-root-tabs" aria-label={t('GitHub 链路', 'GitHub workflow')}>
      {tabs.map(([id, label, Icon]) => <button type="button" key={id} aria-current={tab === id ? 'page' : undefined}
        disabled={busy || Boolean(preview)} onClick={() => {
          if (id === 'pulls') setVisitedPulls(true);
          setTab(id); setError(undefined);
        }}><Icon size={14}/>{label}{id === 'activity' && hasUnknown ? ` (${Math.max(1, pending.length)})` : ''}</button>)}
    </nav>
    <div className="github-stack github-content">
    {hasUnknown && <p className="github-error" role="alert">{t('有操作结果待核对。请在「操作记录」中查询 GitHub 状态。', 'An outcome needs verification. Check GitHub status in Activity.')}</p>}
    {preview ? <section className="github-stack github-section" aria-label={t('写入预览', 'Write preview')}>
      <h3 tabIndex={-1} ref={previewTitle}>{actionText(preview.kind, t)}</h3>
      <GitHubFacts values={[
        [t('账户', 'Account'), [preview.connectionLabel, `@${preview.account}`].filter(Boolean).join(' · ')], [t('仓库', 'Repository'), preview.repository],
        [t('目标', 'Target'), <code>{preview.target}</code>],
        ...(preview.releaseChannel ? [[t('发布类型', 'Release type'), preview.releaseChannel === 'prerelease'
          ? t('预发布', 'Pre-release') : t('正式版', 'Stable')] as [string, string]] : []),
      ]}/>
      {preview.requiredChecks && <GitHubRequiredChecksView requiredChecks={preview.requiredChecks} t={t}/>}
      {!previewAllowed && <p role="alert" className="github-error">{t('无法核实预览中的必需检查。请刷新后重新预览。',
        'Required checks in this preview could not be verified. Refresh and prepare a new preview.')}</p>}
      {preview.lines.length > 0 && <ul className="github-item-list">{preview.lines.map((line, index) => <li className="github-text" key={index}>{line}</li>)}</ul>}
      <div className="github-row">
        <button type="button" className="github-button" disabled={busy} onClick={() => setPreview(undefined)}>{t('返回编辑', 'Return to edit')}</button>
        <button type="button" className="github-button is-primary" disabled={busy || !previewAllowed} onClick={accept}>{t('打开确认', 'Open confirmation')}</button>
      </div>
    </section> : null}
    <div hidden={Boolean(preview)} className="github-stack">
      {tab === 'issues' && <GitHubIssues {...form} onPull={number => { setIssueForPull(number); setTab('pulls'); }}/>}
      <div hidden={tab !== 'pulls'}>
        {(visitedPulls || issueForPull !== undefined) && <GitHubPulls key={issueForPull ?? 'direct'} {...form}
          onNavigate={() => { if (outcome?.status !== 'unknown') setOutcome(undefined); }}
          active={tab === 'pulls' && !preview} status={status} issueNumber={issueForPull} initialPull={initialPull} resolvePullTemplate={resolvePullTemplate}/>}
      </div>
      {tab === 'releases' && <GitHubReleases {...form} assetBusy={busy} onAsset={work => void run(work)}/>}
      {tab === 'activity' && <section className="github-stack">
        <div className="github-row"><h3 className="github-grow">{t('操作记录', 'Activity')}</h3>
          <button type="button" className="github-button" disabled={busy || receipts.loading} onClick={receipts.reload}><RotateCw size={13}/>{t('刷新记录', 'Refresh activity')}</button></div>
        {receipts.loading && <p role="status">{t('正在读取操作记录…', 'Loading activity…')}</p>}
        {receipts.error !== undefined && <p role="alert" className="github-error">{gitHubError(receipts.error, t)}</p>}
        {receipts.value?.length === 0 && <p className="github-muted">{t('暂无操作记录。', 'No recorded actions.')}</p>}
        {receipts.value && <ul className="github-item-list">{receipts.value.map(receipt => <li key={receipt.id} className="github-row">
          <span className="github-grow"><GitHubLink url={receipt.url}>{receipt.target}</GitHubLink> · @{receipt.account} · {outcomeText(receipt, language)}</span>
          {receipt.status === 'unknown' && <button type="button" className="github-button" disabled={busy} onClick={() => verify(receipt.id)}>{t('核对结果', 'Verify outcome')}</button>}
        </li>)}</ul>}
      </section>}
    </div>
    {error !== undefined && <p className="github-error" role="alert">{gitHubError(error, t)}</p>}
    {outcome && <div className="github-row" role="status">
      <span><GitHubLink url={outcome.url}>{outcome.target}</GitHubLink> · {outcomeText(outcome, language)}</span>
      {outcome.status === 'unknown' && <button type="button" className="github-button" disabled={busy} onClick={() => verify(outcome.id)}>{t('核对结果', 'Verify outcome')}</button>}
    </div>}
    </div>
  </div>;
}

function actionText(kind: GitHubMutation['kind'], t: GitHubTranslate) {
  switch (kind) {
    case 'issue-create': return t('预览新建议题', 'Preview new issue');
    case 'issue-comment': return t('预览议题评论', 'Preview issue comment');
    case 'pull-create': return t('预览新建草稿 PR', 'Preview new draft PR');
    case 'pull-update': return t('预览 PR 编辑', 'Preview PR update');
    case 'pull-ready': return t('预览转为待评审', 'Preview marking ready for review');
    case 'pull-review': return t('预览提交评审', 'Preview review submission');
    case 'job-rerun': return t('预览重新运行指定任务', 'Preview rerun for the selected job');
    case 'pull-merge': return t('预览合并 PR', 'Preview PR merge');
    case 'release-create': return t('预览新建发布草稿', 'Preview new release draft');
    case 'release-update': return t('预览更新发布草稿', 'Preview release draft update');
    case 'release-asset': return t('预览上传附件', 'Preview asset upload');
    case 'release-publish': return t('预览发布草稿', 'Preview publishing the draft');
  }
}

function outcomeText(outcome: GitHubOutcome, language: GitHubLanguage) {
  const t = githubTranslate(language);
  switch (outcome.status) {
    case 'succeeded': return t('已完成', 'Completed');
    case 'observed': return t('已从 GitHub 核实', 'Verified on GitHub');
    case 'unknown': return t('结果待核对', 'Outcome needs verification');
    case 'cancelled': return t('已取消', 'Cancelled');
    case 'rejected': return gitHubError(outcome.code, t);
  }
}
