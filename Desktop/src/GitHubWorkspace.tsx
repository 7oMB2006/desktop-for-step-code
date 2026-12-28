import { useEffect, useId, useRef, useState } from 'react';
import { CircleDot, GitPullRequest, History, RotateCw, Tag, Upload, Link2 } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { CollaborationWorkspace, RepositoryTabs } from './CollaborationWorkspace';
import type { GitHubBridge, GitHubConnection, GitHubMutation, GitHubOutcome, GitHubPreview, GitHubScope, GitHubStatus } from './github-contract';
import { GitHubRequiredChecksView, requiredChecksAllowMerge } from './GitHubRequiredChecks';
import { GitHubIssues, GitHubPulls, GitHubReleases, type GitHubFormProps } from './GitHubWorkflow';
import { gitHubError, GitHubFacts, GitHubLink, githubTranslate, useGitHubRead, type GitHubLanguage, type GitHubTranslate } from './github-workspace-ui';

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
  const locks = useRef({ identity: false, mutation: false });
  const [remote, setRemote] = useState(target.scope.remote ?? '');
  const [changing, setChanging] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [destination, setDestination] = useState('');
  const [notice, setNotice] = useState('');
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
  const selectConnection = async (scope: GitHubScope, connectionId: string) => {
    if (locks.current.identity || locks.current.mutation) return;
    locks.current.identity = true; setChanging(true); setError(undefined);
    try { await bridge.githubSelect({ scope, connectionId: connectionId || null }); }
    catch (cause) { setError(cause); }
    finally { locks.current.identity = false; setChanging(false); repository.reload(); }
  };
  return <CollaborationWorkspace platform="GitHub" t={t} busy={changing || mutating} refreshing={repository.loading}
    onClose={onClose} onRefresh={repository.reload} onSettings={onSettings} location={status?.enabled ? {
      repository: status.repository ?? target.workspaceName, branch: status.branch ?? status.headSha?.slice(0, 8),
      account: accountName, expanded: showIdentity, controls: title,
      toggle: account && status.repository ? () => setIdentityOpen(!identityOpen) : undefined,
    } : undefined}>
      {repository.loading && <p className="github-muted" role="status">{t('正在读取 GitHub 工作区…', 'Loading the GitHub workspace…')}</p>}
      {(error !== undefined || repository.error !== undefined) && <p className="github-error" role="alert">{gitHubError(error ?? repository.error, t)}</p>}
      {status && !status.enabled && <button type="button" className="github-button" onClick={onSettings}>{t('前往集成设置启用 GitHub', 'Enable GitHub in Integrations')}</button>}
      {status?.enabled && <>
        <div id={title} hidden={!showIdentity} className="github-stack">
        <strong className="github-text">{target.workspaceName}{target.sessionName ? ` · ${target.sessionName}` : ''}</strong>
        <span className="github-muted github-text">{t('所属项目', 'Project')} · <code>{scope.workspace}</code></span>
        <div className="github-pair github-section">
          <label className="github-field">
            {t('项目默认账户', 'Project default account')}
            <DisclosureSelect value={status.projectConnectionId ?? ''} disabled={disabled || status.storageUnavailable} onChange={event =>
              void selectConnection({ workspace: scope.workspace }, event.currentTarget.value)}>
              <option value="">{t('沿用全局设置', 'Use global settings')}</option>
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
          {!target.scope.remote && status.remotes.length > 0 && <label className="github-field">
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
        {account && account.mode === 'read' && <p className="github-muted">{t('只读连接，写入已禁用。', 'Read-only connection. Writes are blocked.')}</p>}
        {!status.remotes.length && account && account.mode !== 'read' && !status.storageUnavailable && <CreateGitHubRepository
          onCreated={setDestination}
          key={`${key}:${account.id}:${account.revision}`} bridge={bridge} scope={scope} account={account} t={t} disabled={disabled}
          onBusy={busy => { locks.current.mutation = busy; setMutating(busy); }}/>}
        {account && account.mode !== 'read' && status.branch && status.headSha && (status.repository || !status.remotes.length) && <div className="github-row">
          {!status.repository && <label className="github-field github-grow">{t('已有仓库', 'Existing repository')}
            <input placeholder="owner/repository" value={destination} disabled={disabled} onChange={e => setDestination(e.target.value)}/></label>}
          <button className="github-button" type="button" disabled={disabled || (!status.repository && !destination.trim())}
            onClick={async () => {
              if (locks.current.mutation || !status.headSha || !status.branch) return;
              locks.current.mutation = true; setMutating(true); setError(undefined); setNotice('');
              try {
                const result = await bridge.githubPublish({ scope, connectionId: account.id, revision: account.revision,
                  branch: status.branch, headSha: status.headSha, repository: status.repository ?? destination.trim(),
                  action: status.repository ? 'push' : 'add-origin' });
                if (result === 'unknown') setNotice(t('结果未确认，请先核对远端。', 'Unconfirmed. Check the remote first.'));
                if (result === 'succeeded') setNotice(status.repository ? t(`已推送 ${status.branch}`, `Pushed ${status.branch}`) : t('已添加 origin', 'Added origin'));
              } catch (cause) { setError(cause); }
              finally { locks.current.mutation = false; setMutating(false); repository.reload(); }
            }}>{status.repository ? <><Upload size={14}/>{t('推送分支', 'Push branch')}</> : <><Link2 size={14}/>{t('添加 origin', 'Add origin')}</>} · @{account.login}</button>
          {notice && <span role="status">{notice}</span>}
        </div>}
        {status.repository && account && <GitHubRepository key={`${key}:${status.repository}:${account.id}:${account.revision}`} bridge={bridge}
          scope={scope} status={status} language={language} initialPull={target.pull} resolvePullTemplate={resolvePullTemplate}
          onBusy={busy => { locks.current.mutation = busy; setMutating(busy); }}/>}
      </>}
  </CollaborationWorkspace>;
}

function CreateGitHubRepository({ bridge, scope, account, t, disabled, onBusy, onCreated }: {
  onCreated(repository: string): void;
  bridge: GitHubBridge; scope: GitHubScope; account: GitHubConnection; t: GitHubTranslate;
  disabled: boolean; onBusy(value: boolean): void;
}) {
  const lock = useRef(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [result, setResult] = useState<Awaited<ReturnType<GitHubBridge['githubCreateRepository']>>>();
  const [error, setError] = useState<unknown>();
  const title = t('创建 GitHub 仓库', 'Create GitHub repository');
  if (!open) return <button type="button" className="github-button" disabled={disabled} onClick={() => setOpen(true)}>{title}</button>;
  const submit = async () => {
    if (lock.current || disabled || !name || result?.status === 'unknown') return;
    lock.current = true; onBusy(true); setError(undefined); setResult(undefined);
    try {
      const outcome = await bridge.githubCreateRepository({ scope, connectionId: account.id, revision: account.revision, name, visibility });
      if (outcome.status !== 'cancelled') setResult(outcome);
      if (outcome.status === 'succeeded') onCreated(outcome.repository);
    } catch (cause) { setError(cause); }
    finally { lock.current = false; onBusy(false); }
  };
  return <form className="github-stack github-section" aria-label={title} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label className="github-field">{t('仓库名', 'Repository name')}
      <input autoFocus required maxLength={100} value={name} disabled={disabled}
        onChange={event => { setName(event.target.value); setError(undefined); }}/>
    </label>
    <label className="github-field">{t('可见性', 'Visibility')}
      <DisclosureSelect value={visibility} disabled={disabled} onChange={event => setVisibility(event.currentTarget.value === 'public' ? 'public' : 'private')}>
        <option value="private">{t('私有', 'Private')}</option>
        <option value="public">{t('公开', 'Public')}</option>
      </DisclosureSelect>
    </label>
    {error !== undefined && <p className="github-error" role="alert">{gitHubError(error, t)}</p>}
    {result?.status === 'unknown' && <p className="github-error" role="alert">{t(
      `${result.repository} 的创建结果未确认，请先在 GitHub 核对。`, `Creation of ${result.repository} is unconfirmed. Check GitHub first.`)}</p>}
    {result?.status === 'succeeded' && <p role="status"><GitHubLink url={result.url}>{result.repository}</GitHubLink></p>}
    <div className="github-row">
      <button type="submit" className="github-button" disabled={disabled || Boolean(result)}>{t('预览创建', 'Review creation')}</button>
      <button type="button" className="github-button" disabled={disabled} onClick={() => {
        if (result?.status !== 'unknown') { setOpen(false); setResult(undefined); setError(undefined); setName(''); setVisibility('private'); }
      }} hidden={result?.status === 'unknown'}>{t('关闭', 'Close')}</button>
    </div>
  </form>;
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
    ['releases', t('发布', 'Releases'), Tag], ['activity', t('操作记录', 'Activity') + (hasUnknown ? ` (${Math.max(1, pending.length)})` : ''), History],
  ] as const;
  const form: GitHubFormProps = { bridge, scope, language, prepare, disabled: busy || Boolean(preview), revision: readRevision };
  return <div className="github-repository">
    <RepositoryTabs label={t('GitHub 链路', 'GitHub workflow')} tabs={tabs} current={tab}
      disabled={busy || Boolean(preview)} onChange={id => {
        if (id === 'pulls') setVisitedPulls(true);
        setTab(id); setError(undefined);
      }}/>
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
