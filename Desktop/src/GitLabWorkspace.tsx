import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, CircleDot, GitMerge, GitPullRequest, ListChecks, MessageSquare, Plus, RotateCw, Settings2, Tag } from 'lucide-react';
import { CollaborationWorkspace, Pagination, RepositoryTabs, RequestEntry, RequestFilters, RequestSections, RequestSummary, useRequestLayout } from './CollaborationWorkspace';
import { DisclosureSelect } from './DisclosureSelect';
import { IconButton } from './IconButton';
import type { GitHubScope } from './github-contract';
import type {
  GitLabBridge, GitLabMergeRequestDetails, GitLabMutation, GitLabOutcome, GitLabPage, GitLabPipeline, GitLabPreview, GitLabStatus,
} from './gitlab-contract';
import { gitLabError, GitLabLink, gitLabState, GitLabState, gitLabTranslate, useGitLabRead, type GitLabLanguage, type GitLabTranslate } from './gitlab-ui';
import './gitlab.css';

type Route = 'merge-requests' | 'issues' | 'pipelines' | 'releases';
const routes = [
  ['issues', '议题', 'Issues', CircleDot],
  ['merge-requests', '合并请求', 'Merge requests', GitPullRequest],
  ['pipelines', '流水线', 'Pipelines', ListChecks],
  ['releases', '发布', 'Releases', Tag],
] as const;

export function GitLabWorkspace(props: {
  bridge: GitLabBridge;
  language: GitLabLanguage;
  scope: GitHubScope;
  onClose(): void;
  onSettings(): void;
}) {
  return <GitLabWorkspaceView key={JSON.stringify(props.scope)} {...props}/>;
}

function GitLabWorkspaceView({ bridge, language, scope, onClose, onSettings }: Parameters<typeof GitLabWorkspace>[0]) {
  const t = gitLabTranslate(language);
  const identity = useId();
  const [identityOpen, setIdentityOpen] = useState(false);
  const [route, setRoute] = useState<Route>('merge-requests');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [changingAccount, setChangingAccount] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const context = useGitLabRead(() => bridge.gitlabStatus(scope), 'gitlab-scope', revision);
  const status = context.value;
  const account = status?.connections.find(item => item.id === status.selectedId);
  const accounts = status?.connections.filter(item => item.origin === status.origin) ?? [];
  const canRead = status?.enabled && !status.storageUnavailable && status.repository && status.origin && account;
  const blocked = context.loading || context.error !== undefined || changingAccount || busy || previewOpen;
  const refresh = () => { setError(undefined); setRevision(value => value + 1); };
  const selectAccount = async (id: string) => {
    if (lock.current || blocked) return;
    lock.current = true; setChangingAccount(true); setError(undefined);
    try {
      await bridge.gitlabSelect({ scope, connectionId: id || null });
    } catch (error) { setError(error); }
    finally {
      setRevision(value => value + 1);
      lock.current = false; setChangingAccount(false);
    }
  };
  const expanded = identityOpen || !account;
  return <CollaborationWorkspace platform="GitLab" t={t} busy={busy || changingAccount || previewOpen} refreshing={context.loading}
    onClose={onClose} onRefresh={refresh} onSettings={onSettings} location={status?.enabled && status.repository ? {
      repository: status.repository, branch: status.branch ?? status.headSha?.slice(0, 8),
      account: account && [account.label, `@${account.login}`].filter(Boolean).join(' · '),
      expanded, controls: identity, toggle: account ? () => setIdentityOpen(!identityOpen) : undefined,
    } : undefined}>
          {context.loading && <p className="gitlab-muted" role="status">{status ? t('正在刷新 GitLab…', 'Refreshing GitLab…') : t('正在读取 GitLab…', 'Loading GitLab…')}</p>}
          {(error !== undefined || context.error !== undefined) && <p className="gitlab-error" role="alert">{gitLabError(error ?? context.error, t)}</p>}
          {status && !status.enabled && <section className="gitlab-section gitlab-stack">
            <h2>{t('GitLab 尚未启用', 'GitLab is disabled')}</h2>
            <div><button type="button" className="gitlab-button" onClick={onSettings}><Settings2 size={15}/>{t('打开 GitLab 设置', 'Open GitLab settings')}</button></div>
          </section>}
          {status?.enabled && status.storageUnavailable && <p className="gitlab-error" role="alert">{t('此设备的加密凭据存储不可用。', 'Encrypted credential storage is unavailable on this device.')}</p>}
          {status?.enabled && !status.repository && !context.loading && <p role="status" className="gitlab-muted">
            {t('未选中可信的 GitLab 项目远端。连接自托管实例后，可选择该实例的远端。',
              'No trusted GitLab project remote is selected. Connect a self-managed instance to select its remotes.')}
          </p>}
          {status?.enabled && status.repository && <div id={identity} hidden={!expanded} className="github-pair github-section">
            <div className="github-stack">
              <strong><bdi>{status.origin}</bdi></strong>
              <span className="github-muted">{status.branch || t('分离的 HEAD', 'Detached HEAD')}
                {status.headSha && <> · <code title={status.headSha}>{status.headSha.slice(0, 12)}</code></>}</span>
            </div>
            <label className="github-field">{t('GitLab API 账户', 'GitLab API account')}
              <DisclosureSelect value={account?.id ?? ''} disabled={blocked || status.storageUnavailable || !accounts.length}
                onChange={event => void selectAccount(event.currentTarget.value)}>
                <option value="">{t('未选择账户', 'No account selected')}</option>
                {accounts.map(item => <option key={item.id} value={item.id}>{[item.label, `@${item.login}`].filter(Boolean).join(' · ')}</option>)}
              </DisclosureSelect>
            </label>
          </div>}
          {status?.enabled && status.repository && !accounts.length && !status.storageUnavailable && !context.loading &&
            <p className="gitlab-muted" role="status">{t('请在账户设置中连接此 GitLab 实例的账户。', 'Connect an account for this GitLab instance in Settings.')}</p>}
          {canRead && <div className="github-repository">
            <RepositoryTabs label={t('GitLab 项目导航', 'GitLab project navigation')} current={route}
              tabs={routes.map(([id, zh, en, Icon]) => [id, t(zh, en), Icon] as const)}
              disabled={busy || previewOpen || changingAccount} onChange={id => {
                if (route !== id) setRevision(value => value + 1);
                setRoute(id);
              }}/>
            <GitLabRepository key={`${status.origin}:${status.repository}:${account.id}:${account.revision}`}
            bridge={bridge} scope={scope} status={status} origin={status.origin!} language={language} route={route}
            refreshRevision={revision} disabled={context.loading || context.error !== undefined || changingAccount}
            onBusy={setBusy} onPreview={setPreviewOpen}/>
          </div>}
  </CollaborationWorkspace>;
}

type MergeFilter = 'all' | 'opened' | 'closed' | 'merged';

function GitLabRepository({ bridge, scope, status, origin, language, route, refreshRevision, disabled, onBusy, onPreview }: {
  bridge: GitLabBridge;
  scope: GitHubScope;
  status: GitLabStatus;
  origin: string;
  language: GitLabLanguage;
  route: Route;
  refreshRevision: number;
  disabled: boolean;
  onBusy(busy: boolean): void;
  onPreview(open: boolean): void;
}) {
  const t = gitLabTranslate(language);
  const [pages, setPages] = useState<Partial<Record<Route, number>>>({});
  const [filter, setFilter] = useState<MergeFilter>('opened');
  const [selection, setSelection] = useState<number>();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const { pane, split, className } = useRequestLayout(route === 'merge-requests' && !creating && selection !== undefined);
  const [revision, setRevision] = useState(0);
  const [mutation, setMutation] = useState<{ preview: GitLabPreview; request: GitLabMutation }>();
  const [outcome, setOutcome] = useState<GitLabOutcome>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [publishedComment, setPublishedComment] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const focusReturn = useRef<HTMLElement>(null);
  const listFocus = useRef<HTMLElement>(null);
  const resumeListFocus = useRef(false);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewTitle = useId();
  const viewHeading = useRef<HTMLHeadingElement>(null);
  const scopedPage = pages[route] ?? 1;
  const setPage = (page: number) => setPages(previous => ({ ...previous, [route]: page }));
  useEffect(() => {
    if (mutation) previewHeading.current?.focus();
    else if (focusReturn.current?.isConnected) focusReturn.current.focus();
    if (!mutation) focusReturn.current = null;
  }, [mutation]);
  useEffect(() => {
    if (route !== 'merge-requests') return;
    if (resumeListFocus.current) {
      resumeListFocus.current = false;
      if (listFocus.current?.isConnected) listFocus.current.focus();
      else viewHeading.current?.focus();
    } else if (creating || selection !== undefined) viewHeading.current?.focus();
  }, [creating, selection, route]);
  const readRevision = refreshRevision + revision;
  const mergeRequests = useGitLabRead(route === 'merge-requests' && !creating ? () => bridge.gitlabRead({
    scope, query: { kind: 'merge-requests', page: scopedPage, state: filter },
  }) : undefined, `merge-requests:${scopedPage}:${filter}`, readRevision);
  const details = useGitLabRead(route === 'merge-requests' && !creating && selection !== undefined ? () => bridge.gitlabRead({
    scope, query: { kind: 'merge-request', number: selection },
  }) : undefined, `merge-request:${selection}`, readRevision);
  const issues = useGitLabRead(route === 'issues' ? () => bridge.gitlabRead({ scope, query: { kind: 'issues', page: scopedPage } })
    : undefined, `issues:${scopedPage}`, readRevision);
  const pipelines = useGitLabRead(route === 'pipelines' ? () => bridge.gitlabRead({ scope, query: { kind: 'pipelines', page: scopedPage } })
    : undefined, `pipelines:${scopedPage}`, readRevision);
  const releases = useGitLabRead(route === 'releases' ? () => bridge.gitlabRead({ scope, query: { kind: 'releases', page: scopedPage } })
    : undefined, `releases:${scopedPage}`, readRevision);
  const run = async (action: () => Promise<void>) => {
    if (disabled || lock.current) return;
    lock.current = true; setBusy(true); onBusy(true); setError(undefined);
    try { await action(); }
    catch (error) { setError(error); }
    finally { lock.current = false; setBusy(false); onBusy(false); }
  };
  const prepare = (request: GitLabMutation) => {
    if (mutation || unconfirmed) return;
    focusReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void run(async () => {
      setOutcome(undefined);
      const preview = await bridge.gitlabPrepare({ scope, mutation: request });
      setMutation({ preview, request });
      onPreview(true);
    });
  };
  const closePreview = () => {
    setMutation(undefined); onPreview(false);
  };
  const confirm = () => {
    if (!mutation) return;
    void run(async () => {
      try {
        const result = await bridge.gitlabConfirm({ id: mutation.preview.id });
        setOutcome(result);
        if (result.status === 'unknown') setUnconfirmed(true);
        if (result.status === 'succeeded') {
          if (result.kind === 'merge-request-create') { setCreating(false); setFilter('all'); setPage(1); }
          if (result.kind === 'merge-request-comment') setPublishedComment(value => value + 1);
        }
      } catch (error) {
        setUnconfirmed(true);
        throw error;
      } finally {
        closePreview(); setRevision(value => value + 1);
      }
    });
  };
  const readonly = disabled || busy || Boolean(mutation) || unconfirmed;
  const mr = details.value?.mergeRequest;
  const detailBlocked = readonly || details.loading || details.error !== undefined;
  const term = search.trim().toLowerCase();
  const number = /^!?\d+$/.test(term) ? Number(term.replace(/^!/, '')) : 0;
  const lookup = Number.isSafeInteger(number) && number > 0 ? number : undefined;
  const matches = mergeRequests.value?.items.filter(item => lookup ? item.number === lookup :
    [item.title, `@${item.author}`, item.sourceBranch, item.targetBranch].some(value => value.toLowerCase().includes(term))) ?? [];
  const openRequest = (id: number, button?: HTMLElement) => {
    listFocus.current = button ?? null;
    setSelection(id);
    if (lookup) setSearch('');
  };
  return <div className="github-stack github-content">
    {error !== undefined && <p className="gitlab-error" role="alert">{gitLabError(error, t)}</p>}
    {unconfirmed && <div className="gitlab-error gitlab-stack" role="alert">
      <p>{t('此次写入的结果未确认。请在 GitLab 核对目标状态，不要直接重复提交。', 'The write was not confirmed. Check the target in GitLab before taking further action.')}</p>
      {outcome?.url && <GitLabLink origin={origin} url={outcome.url}>{t('在 GitLab 查看', 'View in GitLab')}</GitLabLink>}
    </div>}
    {outcome && outcome.status !== 'unknown' && <div className="gitlab-row">
      {outcome.status === 'rejected'
        ? <p className="gitlab-error" role="alert">{gitLabError(outcome.code, t)}</p>
        : <p role="status">{outcome.status === 'succeeded' ? t('已在 GitLab 完成。', 'Completed on GitLab.') : t('未提交此次操作。', 'This action was not submitted.')}</p>}
      {outcome.url && <GitLabLink origin={origin} url={outcome.url}>{t('在 GitLab 查看', 'View in GitLab')}</GitLabLink>}
    </div>}
    {mutation && <section className="gitlab-stack" aria-labelledby={previewTitle}>
      <h2 id={previewTitle} ref={previewHeading} tabIndex={-1}>{actionLabel(mutation.preview.kind, t)}</h2>
      <dl className="gitlab-facts">
        <div><dt>{t('实例', 'Instance')}</dt><dd>{mutation.preview.origin}</dd></div>
        <div><dt>{t('项目', 'Project')}</dt><dd>{mutation.preview.repository}</dd></div>
        <div><dt>{t('账户', 'Account')}</dt><dd>{[mutation.preview.connectionLabel, `@${mutation.preview.account}`].filter(Boolean).join(' · ')}</dd></div>
        <div><dt>{t('目标', 'Target')}</dt><dd>{mutation.preview.target}</dd></div>
        <div><dt>{t('提交', 'Commit')}</dt><dd><code>{mutation.request.headSha}</code></dd></div>
      </dl>
      <ul className="workbench-list gitlab-preview-lines">{mutation.preview.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
      <div className="gitlab-row">
        <button type="button" className="gitlab-button" onClick={closePreview} disabled={busy}>{t('返回编辑', 'Return to edit')}</button>
        <button type="button" className="gitlab-button is-primary" onClick={confirm} disabled={disabled || busy}>{t('打开确认', 'Open confirmation')}</button>
      </div>
    </section>}
    <section ref={pane} className={className} hidden={Boolean(mutation)}>
      {route === 'merge-requests' && <>
        <div hidden={!creating} className="gitlab-stack">
          {creating && <div className="gitlab-row">
            <IconButton title={t('返回合并请求列表', 'Back to merge requests')} onClick={() => {
              resumeListFocus.current = true; setCreating(false);
            }} disabled={busy}><ArrowLeft size={16}/></IconButton>
            <h2 ref={viewHeading} tabIndex={-1}>{t('新建合并请求', 'New merge request')}</h2>
          </div>}
          {creating && status.branch && status.headSha && <MergeRequestForm branch={status.branch} sha={status.headSha} t={t} disabled={readonly}
            onPrepare={prepare}/>}
        </div>
        {!creating && <>
          <section hidden={selection !== undefined && !split} className="github-stack github-pr-list" aria-label={t('MR 列表', 'MR list')}>
            <div className="github-row">
              <h3 className="github-grow" ref={selection === undefined ? viewHeading : undefined} tabIndex={-1}>{t('合并请求', 'Merge requests')}</h3>
              <IconButton title={t('刷新', 'Refresh')} disabled={busy || mergeRequests.loading} onClick={() => setRevision(n => n + 1)}><RotateCw size={14}/></IconButton>
              <button type="button" className="github-button is-primary" aria-label={t('新建', 'New')} disabled={readonly || !status.branch || !status.headSha}
                title={!status.branch || !status.headSha ? t('创建合并请求需要当前分支及提交。', 'A source branch and commit are required.') : undefined}
                onClick={event => { listFocus.current = event.currentTarget; setSelection(undefined); setCreating(true); }}><Plus size={15}/>{!split && t('新建', 'New')}</button>
            </div>
            <RequestFilters kind="MR" t={t} filter={filter} onFilter={state => { setFilter(state); setPage(1); }}
              options={[['opened', t('开放', 'Open')], ['merged', t('已合并', 'Merged')], ['closed', t('已关闭', 'Closed')], ['all', t('全部', 'All')]]}
              search={search} onSearch={setSearch} disabled={busy} lookup={lookup}
              onOpen={() => { if (lookup) openRequest(lookup); else if (term && matches.length === 1) openRequest(matches[0].number); }}/>
            <ReadStatus read={mergeRequests} t={t}/>
            {mergeRequests.value && !matches.length && (lookup
              ? <button type="button" className="github-button" disabled={busy} onClick={() => openRequest(lookup)}>{t(`打开 MR !${lookup}`, `Open MR !${lookup}`)}</button>
              : <p className="github-muted" role="status">{term ? t('本页没有匹配的 MR。', 'No matches on this page.') : t('此页无 MR。', 'No merge requests on this page.')}</p>)}
            <ul className="github-item-list">{matches.map(item => {
              const state = mergeState(item);
              return <li key={item.number}>
                <RequestEntry title={item.title} state={state} selected={selection === item.number} disabled={busy}
                  summary={`!${item.number} · ${gitLabState(state === 'open' ? 'opened' : state, t)}${item.author ? ` · @${item.author}` : ''}`}
                  onOpen={button => openRequest(item.number, button)}>
                  <code>{item.sourceBranch}</code><ArrowRight size={14}/><code>{item.targetBranch}</code>
                </RequestEntry>
                {!split && <GitLabLink origin={origin} url={item.url}>{t('在 GitLab 打开', 'Open on GitLab')}</GitLabLink>}
              </li>;
            })}</ul>
            <Pagination page={scopedPage} result={mergeRequests.value ?? { complete: true }} setPage={setPage} t={t} busy={mergeRequests.loading}/>
          </section>
          {selection !== undefined && <section className="github-stack github-pr-detail" aria-label={t('合并请求详情', 'Merge request details')}>
            <div className="github-row github-pr-title">
              <IconButton title={t('返回合并请求列表', 'Back to merge requests')} onClick={() => {
                resumeListFocus.current = true; setSelection(undefined);
              }} disabled={busy}><ChevronLeft size={18}/></IconButton>
              <h3 className="github-grow" ref={viewHeading} tabIndex={-1}>{mr ? <GitLabLink origin={origin} url={mr.url}>
                {mr.title} <span className="github-muted">!{mr.number}</span></GitLabLink> : `!${selection}`}</h3>
              <IconButton title={t('刷新', 'Refresh')} disabled={busy || details.loading} onClick={() => setRevision(n => n + 1)}><RotateCw size={14}/></IconButton>
            </div>
            <ReadStatus read={details} t={t}/>
            {details.value && <MergeRequestDetails key={selection} details={details.value} origin={origin} t={t} disabled={detailBlocked}
              commentRevision={publishedComment} onPrepare={prepare}/>}
          </section>}
        </>}
      </>}
      {route === 'issues' && <>
        <h2>{t('议题', 'Issues')}</h2>
        <GitLabList read={issues} t={t} page={scopedPage} onPage={setPage}>
          {item => <li className="gitlab-list-item" key={item.number}>
            <div className="gitlab-row"><CircleDot size={16} aria-hidden="true"/><strong className="gitlab-grow">
              <GitLabLink origin={origin} url={item.url}>#{item.number} {item.title}</GitLabLink>
            </strong><GitLabState state={item.state} t={t}/></div>
            {item.author && <small className="gitlab-muted">@{item.author}</small>}
          </li>}
        </GitLabList>
      </>}
      {route === 'pipelines' && <>
        <h2>{t('流水线', 'Pipelines')}</h2>
        <GitLabList read={pipelines} t={t} page={scopedPage} onPage={setPage}>
          {item => <li key={item.id} className="gitlab-list-item"><PipelineSummary pipeline={item} origin={origin} t={t}/></li>}
        </GitLabList>
      </>}
      {route === 'releases' && <>
        <h2>{t('发布', 'Releases')}</h2>
        <GitLabList read={releases} t={t} page={scopedPage} onPage={setPage}>
          {item => <li key={item.tag} className="gitlab-list-item">
            <div className="gitlab-row"><Tag size={15} aria-hidden="true"/>
              <strong className="gitlab-grow"><GitLabLink origin={origin} url={item.url}>{item.title || item.tag}</GitLabLink></strong>
              <code>{item.tag}</code>
              {item.releasedAt && Number.isFinite(Date.parse(item.releasedAt)) &&
                <time className="gitlab-muted" dateTime={item.releasedAt}>{new Date(item.releasedAt).toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en')}</time>}
            </div>
            {item.body && <p className="gitlab-prose">{item.body}</p>}
          </li>}
        </GitLabList>
      </>}
    </section>
  </div>;
}

function mergeState(item: GitLabMergeRequestDetails['mergeRequest']) {
  return item.state === 'opened' ? item.draft ? 'draft' : 'open' : item.state;
}

function actionLabel(action: GitLabMutation['kind'], t: GitLabTranslate) {
  switch (action) {
    case 'merge-request-create': return t('确认新建合并请求', 'Review merge request creation');
    case 'merge-request-comment': return t('确认发表评论', 'Review comment');
    case 'merge-request-merge': return t('确认合并请求', 'Review merge');
  }
}

function MergeRequestForm({ branch, sha, t, disabled, onPrepare }: {
  branch: string; sha: string; t: GitLabTranslate; disabled: boolean; onPrepare(mutation: GitLabMutation): void;
}) {
  return <form className="gitlab-stack gitlab-form" onSubmit={event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const targetBranch = String(values.get('target')).trim();
    const title = String(values.get('title')).trim();
    if (!targetBranch || !title) return;
    onPrepare({ kind: 'merge-request-create', sourceBranch: branch, headSha: sha, targetBranch, title, body: String(values.get('body')).trim() });
  }}>
    <div className="gitlab-pair">
      <label className="gitlab-field">{t('来源分支', 'Source branch')}<input readOnly value={branch}/></label>
      <label className="gitlab-field">{t('目标分支', 'Target branch')}<input name="target" required maxLength={255} disabled={disabled}
        onInput={event => event.currentTarget.setCustomValidity(event.currentTarget.value.trim() === branch
          ? t('目标分支不能与来源分支相同。', 'The target branch must differ from the source branch.') : '')}/></label>
    </div>
    <label className="gitlab-field">{t('标题', 'Title')}<input name="title" required maxLength={255} disabled={disabled}/></label>
    <label className="gitlab-field">{t('说明（可选）', 'Description (optional)')}<textarea name="body" maxLength={10000} rows={5} disabled={disabled}/></label>
    <div><button type="submit" className="gitlab-button is-primary" disabled={disabled}><GitPullRequest size={15}/>{t('预览合并请求', 'Review merge request')}</button></div>
  </form>;
}

function MergeRequestDetails({ details, origin, t, disabled, commentRevision, onPrepare }: {
  details: GitLabMergeRequestDetails; origin: string; t: GitLabTranslate; disabled: boolean; commentRevision: number;
  onPrepare(mutation: GitLabMutation): void;
}) {
  const item = details.mergeRequest;
  const [section, setSection] = useState<'checks' | 'discussion' | 'description'>('checks');
  const opened = item.state === 'opened';
  const canMerge = opened && !item.draft && item.mergeStatus === 'mergeable' && item.headSha;
  return <>
    <RequestSummary state={mergeState(item)} label={gitLabState(item.draft && opened ? 'draft' : item.state, t)}
      author={item.author} head={item.headSha}
      route={<><code>{item.sourceBranch}</code><ArrowRight size={14}/><code>{item.targetBranch}</code></>}/>
    <RequestSections<typeof section> label={t('MR 内容', 'MR sections')} current={section} onChange={setSection}
      sections={[['checks', t('检查与流水线', 'Checks and pipelines')], ['discussion', t('讨论', 'Discussion')],
        ['description', t('说明', 'Description')]]}/>
    {section === 'description' && <p className="gitlab-prose">{item.body || t('暂无说明。', 'No description.')}</p>}
    <div hidden={section !== 'checks'} className="github-stack">
    {details.pipeline ? <section className="gitlab-stack">
      <h4>{t('当前合并请求流水线', 'Merge request pipeline')}</h4>
      <PipelineSummary pipeline={details.pipeline} origin={origin} t={t}/>
    </section> : <p className="github-muted">{t('未读取到流水线。', 'No pipeline returned.')}</p>}
    {opened && <section className="gitlab-stack gitlab-section">
      <h4>{t('合并状态', 'Merge status')}</h4>
      {canMerge ? <div className="gitlab-row">
        <p>{t('GitLab 当前允许合并。', 'GitLab currently allows merging.')}</p>
        <button className="github-button" type="button" disabled={disabled} onClick={() => onPrepare({
          kind: 'merge-request-merge', number: item.number, headSha: item.headSha,
        })}><GitMerge size={15}/>{t('预览合并', 'Review merge')}</button>
      </div> : <p className="gitlab-muted">{mergeBlockLabel(item.draft ? 'draft_status' : item.mergeStatus, t)}</p>}
    </section>}
    </div>
    <section hidden={section !== 'discussion'} className="github-stack" aria-label={t('讨论', 'Discussion')}>
      {details.notes.items.length === 0 && <p className="gitlab-muted">{t('暂无讨论。', 'No discussion yet.')}</p>}
      <ul className="workbench-list">{details.notes.items.map(note => <li key={note.id} className="gitlab-list-item">
        <div className="gitlab-row"><strong>{note.author ? `@${note.author}` : t('GitLab', 'GitLab')}</strong>
          {note.system && <small className="gitlab-muted">{t('系统活动', 'System activity')}</small>}</div>
        <p className="gitlab-prose">{note.body}</p>
      </li>)}</ul>
      {!details.notes.complete && <p className="gitlab-muted">{t('此处只显示部分讨论。', 'Only part of the discussion is shown here.')} <GitLabLink origin={origin} url={item.url}>{t('查看完整讨论', 'View full discussion')}</GitLabLink></p>}
      {item.state !== 'locked' && <form key={commentRevision} className="gitlab-stack gitlab-form" onSubmit={event => {
        event.preventDefault();
        const body = String(new FormData(event.currentTarget).get('comment')).trim();
        if (body && item.headSha) onPrepare({ kind: 'merge-request-comment', number: item.number, headSha: item.headSha, body });
      }}>
        <label className="github-field">{t('评论', 'Comment')}
          <textarea name="comment" rows={3} maxLength={10000} required disabled={disabled || !item.headSha}/>
        </label>
        <div><button type="submit" className="github-button" disabled={disabled || !item.headSha}>
          <MessageSquare size={15}/>{t('预览评论', 'Review comment')}
        </button></div>
      </form>}
    </section>
  </>;
}

function mergeBlockLabel(status: string, t: GitLabTranslate) {
  switch (status) {
    case 'checking': case 'unchecked': case 'preparing': return t('GitLab 正在核对合并条件。', 'GitLab is checking merge requirements.');
    case 'draft_status': return t('草稿请求不能合并。', 'Draft requests cannot be merged.');
    case 'conflict': return t('存在合并冲突。', 'Merge conflicts must be resolved.');
    case 'not_approved': return t('尚未获得必需的审批。', 'Required approvals are missing.');
    case 'ci_must_pass': case 'ci_still_running': return t('必需流水线尚未通过。', 'The required pipeline has not passed.');
    case 'discussions_not_resolved': return t('仍有未解决的讨论。', 'Some discussions are unresolved.');
    default: return t('GitLab 暂未确认可合并。', 'GitLab has not confirmed this request can merge.');
  }
}

function PipelineSummary({ pipeline, origin, t }: { pipeline: GitLabPipeline; origin: string; t: GitLabTranslate }) {
  return <div className="gitlab-stack gitlab-pipeline">
    <div className="gitlab-row"><ListChecks size={16} aria-hidden="true"/><strong className="gitlab-grow">
      <GitLabLink origin={origin} url={pipeline.url}>{pipeline.name || `#${pipeline.id}`}</GitLabLink>
    </strong><GitLabState state={pipeline.status} t={t}/></div>
    {pipeline.name && <small className="gitlab-muted">#{pipeline.id}</small>}
    <small className="gitlab-muted">{pipeline.ref} · <code title={pipeline.sha}>{pipeline.sha.slice(0, 12)}</code></small>
  </div>;
}

function ReadStatus({ read, t }: { read: { loading: boolean; error?: unknown }; t: GitLabTranslate }) {
  return <>
    {read.loading && <p className="gitlab-muted" role="status">{t('正在读取…', 'Loading…')}</p>}
    {read.error !== undefined && <p className="gitlab-error" role="alert">{gitLabError(read.error, t)}</p>}
  </>;
}

function GitLabList<T>({ read, t, page, onPage, children }: {
  read: { loading: boolean; error?: unknown; value?: GitLabPage<T> };
  t: GitLabTranslate;
  page: number;
  onPage(page: number): void;
  children(item: T): ReactNode;
}) {
  return <>
    <ReadStatus read={read} t={t}/>
    {read.value && (read.value.items.length
      ? <ul className="workbench-list">{read.value.items.map(children)}</ul>
      : <p className="gitlab-muted">{t('没有记录。', 'No records.')}</p>)}
    <Pagination page={page} result={read.error === undefined && read.value || { complete: true }} t={t} setPage={onPage} busy={read.loading}/>
  </>;
}
