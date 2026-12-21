import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, CircleCheck, CircleDashed, CircleX, Clock3, GitCommitHorizontal, GitMerge, MessageSquare, Plus, RotateCw, Search } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { DisclosureChevron } from './DisclosureChevron';
import { DisclosureSelect } from './DisclosureSelect';
import type { GitHubBridge, GitHubCheck, GitHubFileGrant, GitHubMutation, GitHubPage, GitHubPull, GitHubQuery, GitHubRequiredChecks, GitHubReview,
  GitHubReadResult, GitHubRelease, GitHubRun, GitHubScope, GitHubStatus } from './github-contract';
import { GitHubRequiredChecksView, requiredChecksAllowMerge, requiredChecksForHead } from './GitHubRequiredChecks';
import type { GitHubPullTemplate, GitHubWorkspaceTarget } from './GitHubWorkspace';
import { gitHubError, GitHubFacts, GitHubLink, githubTranslate, useGitHubRead, type GitHubLanguage, type GitHubTranslate } from './github-workspace-ui';

export interface GitHubFormProps {
  bridge: GitHubBridge;
  scope: GitHubScope;
  language: GitHubLanguage;
  disabled: boolean;
  revision: number;
  prepare(mutation: GitHubMutation): void;
}

function useQuery<Q extends GitHubQuery>(props: GitHubFormProps, query?: Q) {
  return useGitHubRead<GitHubReadResult<Q>>(query ? () => props.bridge.githubRead({ scope: props.scope, query }) : undefined,
    `${props.revision}:${JSON.stringify(query)}`);
}

function ReadFeedback({ reading, t }: { reading: { loading: boolean; error: unknown }; t: GitHubTranslate }) {
  if (reading.loading) return <p className="github-muted" role="status">{t('正在读取 GitHub…', 'Reading GitHub…')}</p>;
  if (reading.error !== undefined) return <p className="github-error" role="alert">{gitHubError(reading.error, t)}</p>;
  return null;
}

function Pagination({ page, result, setPage, t, busy }: {
  page: number; result: GitHubPage<unknown>; setPage(page: number): void; t: GitHubTranslate; busy?: boolean;
}) {
  if (page === 1 && result.complete) return null;
  return <div className="github-row">
    <button type="button" className="github-button" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}><ChevronLeft size={13}/>{t('上一页', 'Previous')}</button>
    <span className="github-mono">{t(`第 ${page} 页`, `Page ${page}`)}</span>
    <button type="button" className="github-button" disabled={result.complete || busy} onClick={() => setPage(page + 1)}>{t('下一页', 'Next')}<ChevronRight size={13}/></button>
  </div>;
}

function TitleBodyFields({ title, body, setTitle, setBody, t, disabled }: {
  title: string; body: string; setTitle(title: string): void; setBody(body: string): void; t: GitHubTranslate; disabled: boolean;
}) {
  return <>
    <label className="github-field">{t('标题', 'Title')}
      <input value={title} maxLength={250} disabled={disabled} required onChange={event => setTitle(event.target.value)}/>
    </label>
    <label className="github-field">{t('正文', 'Body')}
      <textarea value={body} rows={4} maxLength={16_000} disabled={disabled} onChange={event => setBody(event.target.value)}/>
    </label>
  </>;
}

function PrepareButton({ t, disabled }: { t: GitHubTranslate; disabled: boolean }) {
  return <div className="github-row"><button type="submit" className="github-button is-primary" disabled={disabled}>{t('预览写入', 'Preview write')}</button></div>;
}

function RefreshButton({ t, disabled, onClick }: { t: GitHubTranslate; disabled: boolean; onClick(): void }) {
  return <button type="button" className="icon-button" title={t('刷新', 'Refresh')} aria-label={t('刷新', 'Refresh')} disabled={disabled} onClick={onClick}><RotateCw size={14}/></button>;
}

export function GitHubIssues(props: GitHubFormProps & { onPull(number: number): void }) {
  const { language, disabled, prepare, onPull } = props;
  const t = githubTranslate(language);
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [selected, setSelected] = useState<number>();
  const [comment, setComment] = useState('');
  const issues = useQuery(props, { kind: 'issues', page });
  const current = issues.value?.items.find(issue => issue.number === selected);
  return <section className="github-stack">
    <div className="github-row"><h3 className="github-grow">{t('议题', 'Issues')}</h3>
      <RefreshButton t={t} disabled={issues.loading} onClick={issues.reload}/>
      <button type="button" className="github-button" aria-expanded={showCreate} disabled={disabled} onClick={() => setShowCreate(value => !value)}>{t('新建议题', 'New issue')}</button>
    </div>
    {showCreate && <form className="github-stack github-section" onSubmit={event => {
      event.preventDefault(); prepare({ kind: 'issue-create', title: title.trim(), body });
    }}>
      <TitleBodyFields {...{ title, body, setTitle, setBody, t, disabled }}/><PrepareButton t={t} disabled={disabled || !title.trim()}/>
    </form>}
    <ReadFeedback reading={issues} t={t}/>
    {issues.value?.items.length === 0 && <p className="github-muted">{t('此页无议题。', 'No issues on this page.')}</p>}
    {issues.value && <>
      <ul className="github-item-list">{issues.value.items.map(issue => <li key={issue.number} className="github-row">
        <span className="github-grow"><GitHubLink url={issue.url}>#{issue.number} {issue.title}</GitHubLink> · @{issue.author} · {issue.state === 'open' ? t('开放', 'Open') : t('已关闭', 'Closed')}</span>
        <button type="button" className="github-button" aria-expanded={selected === issue.number} onClick={() => {
          setSelected(selected === issue.number ? undefined : issue.number); setComment('');
        }}>{t('详情', 'Details')}</button>
      </li>)}</ul>
      <Pagination page={page} result={issues.value} setPage={setPage} t={t}/>
    </>}
    {current && <section className="github-stack github-section" aria-label={t('议题详情', 'Issue details')}>
      <h4>#{current.number} {current.title}</h4>
      {current.body && <p className="github-text">{current.body}</p>}
      {current.state === 'open' && <div className="github-row"><button type="button" className="github-button" disabled={disabled} onClick={() => onPull(current.number)}>
        {t('关联草稿 PR', 'Draft a linked pull request')}
      </button></div>}
      <form className="github-stack" onSubmit={event => {
        event.preventDefault(); prepare({ kind: 'issue-comment', number: current.number, body: comment });
      }}>
        <label className="github-field">{t('议题评论', 'Issue comment')}<textarea required rows={3} value={comment} maxLength={16_000} disabled={disabled} onChange={event => setComment(event.target.value)}/></label>
        <PrepareButton t={t} disabled={disabled || !comment.trim()}/>
      </form>
    </section>}
  </section>;
}

type PullTarget = Exclude<NonNullable<GitHubWorkspaceTarget['pull']>, { create: true }>;

export function GitHubPulls(props: GitHubFormProps & {
  active: boolean;
  onNavigate(): void;
  status: GitHubStatus; initialPull?: GitHubWorkspaceTarget['pull']; issueNumber?: number;
  resolvePullTemplate?: (inputs: { issueNumber?: number; branch?: string; repository?: string }) => GitHubPullTemplate;
}) {
  const { language, disabled, initialPull, issueNumber } = props;
  const t = githubTranslate(language);
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(issueNumber !== undefined || Boolean(initialPull && 'create' in initialPull));
  const [selected, setSelected] = useState<PullTarget | undefined>(initialPull && 'number' in initialPull && !issueNumber ? initialPull : undefined);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'open' | 'closed' | 'all'>('open');
  const listing = !showCreate && !selected;
  const pane = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 760));
    observer.observe(pane.current!);
    return () => observer.disconnect();
  }, []);
  const split = wide && !!selected;
  const pulls = useQuery(props, props.active && (listing || split) ? { kind: 'pulls', page, state: filter } : undefined);
  const term = search.trim().toLowerCase();
  const number = /^#?\d+$/.test(term) ? Number(term.replace(/^#/, '')) : 0;
  const lookup = Number.isSafeInteger(number) && number > 0;
  const matches = pulls.value?.items.filter(pull => lookup ? pull.number === number :
    [pull.title, `@${pull.author}`, pull.headRef, pull.baseRef, pull.headRepository].some(value => value?.toLowerCase().includes(term))) ?? [];
  const openPull = (number: number) => {
    props.onNavigate();
    setShowCreate(false);
    setSelected({ number });
    if (lookup) setSearch('');
  };
  const back = <button type="button" className="icon-button" title={t('PR 列表', 'PR list')} aria-label={t('PR 列表', 'PR list')} disabled={disabled}
    onClick={() => { props.onNavigate(); setShowCreate(false); setSelected(undefined); }}><ChevronLeft size={18}/></button>;
  return <section ref={pane} className={`github-stack github-pulls${split ? ' is-split' : ''}`}>
    {showCreate && <div className="github-row">{back}<h3>{t('新建草稿 PR', 'New draft PR')}</h3></div>}
    {(listing || split) && <section className="github-stack github-pr-list" aria-label={t('PR 列表', 'PR list')}>
      <div className="github-row">
        <h3 className="github-grow">{t('拉取请求', 'Pull requests')}</h3>
        <RefreshButton t={t} disabled={pulls.loading} onClick={pulls.reload}/>
        <button type="button" className="github-button is-primary" disabled={disabled} aria-label={t('新建草稿 PR', 'New draft PR')}
          title={t('新建草稿 PR', 'New draft PR')} onClick={() => { props.onNavigate(); setSelected(undefined); setShowCreate(true); }}>
          <Plus size={15}/>{!split && t('新建草稿 PR', 'New draft PR')}
        </button>
      </div>
      <div className="workbench-segmented github-pr-filters" role="group" aria-label={t('PR 状态', 'PR status')}>
        {([['open', t('开放', 'Open')], ['closed', t('已关闭', 'Closed')], ['all', t('全部', 'All')]] as const).map(([state, label]) =>
          <button type="button" key={state} aria-pressed={filter === state} onClick={() => {
            if (filter !== state) { setPage(1); setFilter(state); setSearch(''); }
          }}>{label}</button>)}
      </div>
      <form className="github-row github-pr-search" onSubmit={event => {
        event.preventDefault();
        if (!disabled && lookup) openPull(number);
        else if (!disabled && term && matches.length === 1) openPull(matches[0].number);
      }}>
        <label className="github-field github-grow">
          <Search size={15}/>
          <input type="search" value={search} aria-label={t('按编号打开 PR 或筛选本页', 'Open PR by number or filter this page')}
            placeholder={t('PR 编号或筛选本页', 'PR # or filter this page')} onChange={event => setSearch(event.target.value)}/>
        </label>
        {lookup && <button type="submit" disabled={disabled} className="icon-button" aria-label={t('查询 PR', 'Look up PR')} title={t(`打开 #${number}`, `Open #${number}`)}><ArrowRight size={16}/></button>}
      </form>
    <ReadFeedback reading={pulls} t={t}/>
    {pulls.value && !matches.length && (lookup
      ? <button type="button" className="github-button" disabled={disabled} onClick={() => openPull(number)}>{t(`打开 PR #${number}`, `Open PR #${number}`)}</button>
      : <p className="github-muted" role="status">{term ? t('本页没有匹配的 PR。', 'No matches on this page.') : t('此页无 PR。', 'No pull requests on this page.')}</p>)}
    {pulls.value && <>
      <ul className="github-item-list">{matches.map(pull => <li key={pull.number}>
        <button type="button" className="github-pr-entry" data-pr={pullState(pull)} aria-current={selected?.number === pull.number ? 'page' : undefined}
          disabled={disabled} onClick={() => openPull(pull.number)}>
          <strong>{pull.title}</strong>
          <span>#{pull.number} · {pullLabel(pull, t)} · @{pull.author}</span>
          <span className="github-route"><PullRoute pull={pull} repository={props.status.repository}/></span>
        </button>
        {!split && <GitHubLink url={pull.url}>{t('在 GitHub 打开', 'Open on GitHub')}</GitHubLink>}
      </li>)}</ul>
      <Pagination page={page} result={pulls.value} setPage={setPage} t={t}/>
    </>}
    </section>}
    <div hidden={!showCreate}><GitHubPullCreate {...props}/></div>
    {selected && <GitHubPullDetail key={`${selected.number}:${selected.headSha ?? ''}`} {...props} selected={selected} back={back} repository={props.status.repository}/>}
  </section>;
}

function pullState(pull: GitHubPull) {
  return pull.merged ? 'merged' : pull.state === 'closed' ? 'closed' : pull.draft ? 'draft' : 'open';
}

function pullLabel(pull: GitHubPull, t: GitHubTranslate) {
  return { merged: t('已合并', 'Merged'), closed: t('已关闭', 'Closed'), draft: t('草稿', 'Draft'), open: t('开放', 'Open') }[pullState(pull)];
}

function PullRoute({ pull, repository }: { pull: GitHubPull; repository?: string }) {
  const fork = pull.headRepository && pull.headRepository.toLowerCase() !== repository?.toLowerCase();
  return <><code>{fork && `${pull.headRepository}:`}{pull.headRef}</code><ArrowRight size={14}/><code>{pull.baseRef}</code></>;
}

function GitHubPullCreate({ status, issueNumber, resolvePullTemplate, language, prepare, disabled }: GitHubFormProps & {
  status: GitHubStatus; issueNumber?: number;
  resolvePullTemplate?: (inputs: { issueNumber?: number; branch?: string; repository?: string }) => GitHubPullTemplate;
}) {
  const t = githubTranslate(language);
  const [base, setBase] = useState('');
  const [head, setHead] = useState(status.branch ?? '');
  const [sha, setSha] = useState(status.headSha ?? '');
  const [headRemote, setHeadRemote] = useState('');
  const [expanded, setExpanded] = useState(!status.headSha || status.remotes.length > 1);
  const validSha = /^[a-f\d]{40}$/i.test(sha);
  const [issue, setIssue] = useState(issueNumber ? `${issueNumber}` : '');
  const defaults = resolvePullTemplate?.({ issueNumber: Number(issue) || undefined, branch: head, repository: status.repository });
  const [titleOverride, setTitle] = useState<string>();
  const [bodyOverride, setBody] = useState<string>();
  const title = titleOverride ?? defaults?.prTitle ?? '';
  const body = bodyOverride ?? defaults?.prBody ?? '';
  return <form className="github-stack github-draft" onSubmit={event => {
    event.preventDefault();
    prepare({ kind: 'pull-create', baseRef: base.trim(), headRef: head.trim(), headSha: sha.trim().toLowerCase(), headRemote: headRemote || undefined,
      title: title.trim(), body, issueNumber: Number(issue) || undefined });
  }}>
    <div className="github-compare">
      <label className="github-field">{t('已推送的来源分支', 'Pushed head branch')}<input required maxLength={255} value={head} disabled={disabled} onChange={event => setHead(event.target.value)}/></label>
      <ArrowRight size={16} aria-hidden="true"/>
      <label className="github-field">{t('目标分支', 'Base branch')}<input required maxLength={255} value={base} disabled={disabled} onChange={event => setBase(event.target.value)}/></label>
    </div>
    <button type="button" className="github-source" aria-expanded={expanded || !validSha} disabled={!validSha}
      onClick={() => setExpanded(!expanded)}>
      <GitCommitHorizontal size={15}/>{t('来源', 'Source')} · <bdi>{headRemote || status.repository}</bdi>
      <code title={sha}>{sha.slice(0, 8)}</code><DisclosureChevron/>
    </button>
    <div className="github-pair" hidden={!expanded && validSha}>
      <label className="github-field">{t('来源远端', 'Head remote')}
        <DisclosureSelect value={headRemote} disabled={disabled} onChange={event => setHeadRemote(event.target.value)}>
          <option value="">{t('使用目标仓库的远端', 'Use the target repository remote')}</option>
          {status.remotes.map(remote => <option value={remote.name} key={remote.name}>{remote.name} · {remote.repository}</option>)}
        </DisclosureSelect>
      </label>
      <label className="github-field">{t('已推送的来源提交 SHA', 'Pushed head SHA')}
        <input required maxLength={40} minLength={40} pattern="[A-Fa-f0-9]{40}" spellCheck={false} value={sha} disabled={disabled} onChange={event => setSha(event.target.value)}/>
      </label>
    </div>
    <TitleBodyFields {...{ title, body, setTitle, setBody, t, disabled }}/>
    {defaults?.source && <p className="github-muted">{t('仓库模板来源', 'Repository template source')} · <code>{defaults.source}</code></p>}
    <div className="github-row github-draft-footer">
      <label>{t('关联议题编号（可选）', 'Linked issue number (optional)')}
        <span className="github-field"><input type="number" min={1} step={1} placeholder="#" value={issue} disabled={disabled} onChange={event => setIssue(event.target.value)}/></span>
      </label>
      <PrepareButton t={t} disabled={disabled || !base.trim() || !head.trim() || !validSha || !title.trim()}/>
    </div>
  </form>;
}

function PullMarkdown({ body }: { body: string }) {
  return <div className="github-markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => <GitHubLink url={href}>{children}</GitHubLink>,
    img: ({ alt }) => alt ? <span>{alt}</span> : null,
  }}>{body}</Markdown></div>;
}

function ReviewTimeline({ reviews, head, t, language }: { reviews: GitHubReview[]; head: string; t: GitHubTranslate; language: GitHubLanguage }) {
  const states: Record<string, [typeof CircleCheck, string]> = {
    APPROVED: [CircleCheck, t('已批准', 'Approved')],
    CHANGES_REQUESTED: [CircleX, t('请求修改', 'Requested changes')],
    COMMENTED: [MessageSquare, t('发表了评论', 'Commented')],
    DISMISSED: [CircleDashed, t('评审已撤销', 'Review dismissed')],
    PENDING: [Clock3, t('待提交', 'Pending')],
  };
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  return <ol className="github-reviews">{reviews.map(review => {
    const [Icon, label] = Object.hasOwn(states, review.state) ? states[review.state] : [MessageSquare, review.state] as const;
    return <li key={review.id} data-review={review.state}>
      <div className="github-row">
        <Icon size={17} aria-hidden="true"/><strong>@{review.author}</strong><b>{label}</b>
        <span className="github-muted">{review.commitSha === head ? t('当前提交', 'Current commit')
          : review.commitSha ? t('其他提交', 'Other commit') : t('提交未提供', 'Commit unavailable')}
          {review.commitSha && <code title={review.commitSha}> {review.commitSha.slice(0, 8)}</code>}</span>
        {review.submittedAt !== undefined && <time className="github-muted" dateTime={new Date(review.submittedAt).toISOString()}>{date.format(review.submittedAt)}</time>}
      </div>
      {review.body && <PullMarkdown body={review.body}/>}
    </li>;
  })}</ol>;
}

function GitHubPullDetail(props: GitHubFormProps & { selected: PullTarget; back: React.ReactNode; repository?: string }) {
  const { language, disabled, selected } = props;
  const t = githubTranslate(language);
  const detail = useQuery(props, { kind: 'pull', number: selected.number, headSha: selected.headSha });
  const [run, setRun] = useState<GitHubRun>();
  const [section, setSection] = useState<'checks' | 'reviews' | 'description'>('checks');
  const [showChecks, setShowChecks] = useState(false);
  const pull = detail.value?.pull;
  const requiredChecks = pull && requiredChecksForHead(detail.value?.requiredChecks, pull.headSha);
  const items = detail.value?.checks.items ?? [];
  const failed = items.filter(item => checkRank(item) === 0).length;
  const running = items.filter(item => !item.conclusion && ['pending', 'queued', 'in_progress'].includes(item.status)).length;
  const passed = items.filter(item => checkRank(item) === 2).length;
  const summarize = items.length > 0 && !detail.value?.checksUnavailable;
  const chooseRun = (next: GitHubRun) => setRun(current => current?.id === next.id && current.attempt === next.attempt ? undefined : next);
  const mergeLabels: Record<string, string> = {
    blocked: t('暂不能合并', 'Merge blocked'), dirty: t('有合并冲突', 'Merge conflicts'),
    behind: t('落后于目标分支', 'Behind base branch'), clean: t('无冲突', 'No conflicts'),
    unstable: t('检查异常', 'Checks not passing'), unknown: t('合并状态未知', 'Merge state unknown'),
    draft: t('草稿', 'Draft'),
  };
  return <section className="github-stack github-pr-detail" aria-label={t('PR 详情', 'Pull request details')}>
    <div className="github-row github-pr-title">{props.back}<h3 className="github-grow">{pull ? <GitHubLink url={pull.url}>{pull.title} <span className="github-muted">#{pull.number}</span></GitHubLink> : `#${selected.number}`}</h3>
      <RefreshButton t={t} disabled={detail.loading || disabled} onClick={() => { setRun(undefined); detail.reload(); }}/></div>
    <ReadFeedback reading={detail} t={t}/>
    {detail.value && pull && <>
      <div className="github-route">
        <span className="github-pr-state" data-pr={pullState(pull)}>{pullLabel(pull, t)}</span>
        {pull.author && <strong>@{pull.author}</strong>}
        <PullRoute pull={pull} repository={props.repository}/>
        <span className="github-muted" title={pull.headSha}><GitCommitHorizontal size={14}/> {pull.headSha.slice(0, 8)}</span>
        {pull.state === 'open' && !(pull.draft && pull.mergeableState === 'draft') && !(pull.mergeableState === 'blocked' && requiredChecks?.state === 'failed') && <span className="github-muted" title={pull.mergeableState}>
          {mergeLabels[pull.mergeableState || 'unknown'] ?? pull.mergeableState}
        </span>}
      </div>
      {pull.state === 'open' && requiredChecks && <GitHubRequiredChecksView compact requiredChecks={requiredChecks} t={t}/>}
      <nav className="git-workbench-tabs github-pr-sections" aria-label={t('PR 内容', 'PR sections')}>
        {([['checks', t('检查与工作流', 'Checks and workflows')], ['reviews', t('评审记录', 'Review history')],
          ['description', t('说明', 'Description')]] as const).map(([id, label]) =>
          <button type="button" key={id} aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
      {section === 'description' && <PullMarkdown body={pull.body || t('暂无说明。', 'No description.')}/>}
      {section === 'reviews' && <section className="github-stack" aria-label={t('评审记录', 'Review history')}>
          {detail.value.reviews.items.length === 0 && <p className="github-muted">{t('暂无评审记录。', 'No reviews returned.')}</p>}
          <ReviewTimeline reviews={detail.value.reviews.items} head={pull.headSha} language={language} t={t}/>
          {!detail.value.reviews.complete && <GitHubLink url={pull.url}>{t('在 GitHub 查看完整评审记录', 'See the complete review history on GitHub')}</GitHubLink>}
        </section>}
      <div hidden={section !== 'checks'} className="github-stack">
        <section className="github-stack" aria-label={t('当前 head 的检查', 'Checks for the current head')}>
          {summarize ? <button type="button" className="github-source github-all-checks" aria-expanded={showChecks}
            onClick={() => setShowChecks(!showChecks)}>
            <strong>{t('全部检查', 'Checks for the current head')} ({items.length}{!detail.value.checks.complete && '+'})</strong>
            {failed > 0 && <span data-rank="0"><CircleX size={14}/>{t(`${failed} 项失败`, `${failed} failed`)}</span>}
            {running > 0 && <span><Clock3 size={14}/>{t(`${running} 项进行中`, `${running} in progress`)}</span>}
            {passed > 0 && <span data-rank="2"><CircleCheck size={14}/>{t(`${passed} 项通过`, `${passed} passed`)}</span>}
            <DisclosureChevron/>
          </button> : <h4>{t('当前提交的检查', 'Checks for the current head')}</h4>}
          {detail.value.checksUnavailable && <p className="github-error">{gitHubError(detail.value.checksUnavailable, t)}</p>}
          {!detail.value.checksUnavailable && (!summarize || showChecks) && <GitHubChecks checks={items} t={t}/>}
          {!detail.value.checks.complete && <GitHubLink url={pull.url}>{t('在 GitHub 查看完整检查', 'See all checks on GitHub')}</GitHubLink>}
          {detail.value.statusesUnavailable && <p className="github-error">{gitHubError(detail.value.statusesUnavailable, t)}</p>}
          {detail.value.statuses && <>
            <p>{t('提交状态', 'Commit statuses')} · {detail.value.statuses.state}</p>
            <GitHubChecks checks={detail.value.statuses.items} t={t}/>
          </>}
        </section>
      <section className="github-stack github-runs" aria-label="GitHub Actions">
        <h4>{t('工作流', 'Workflows')}</h4>
        {detail.value.actionsUnavailable && <p className="github-error">{gitHubError(detail.value.actionsUnavailable, t)}</p>}
        {!detail.value.actionsUnavailable && detail.value.actions.items.length === 0 && <p className="github-muted">{t('此 head 暂无工作流运行。', 'No workflow runs returned for this head.')}</p>}
        <ul className="github-item-list">{orderedChecks(detail.value.actions.items).map(item => {
          const expanded = run?.id === item.id && run.attempt === item.attempt;
          return <li key={`${item.id}:${item.attempt}`} className="github-run">
            <button type="button" className="github-row github-source" aria-expanded={expanded} onClick={() => chooseRun(item)}>
              <CheckRow check={item} t={t}/>
              <span className="github-muted">{t(`第 ${item.attempt} 次运行`, `Attempt ${item.attempt}`)}</span>
              <DisclosureChevron/>
            </button>
            {expanded && <GitHubJobs key={pull.headSha} {...props} pull={pull} run={item}/>}
          </li>;
        })}</ul>
        {!detail.value.actions.complete && <GitHubLink url={pull.url}>{t('在 GitHub 查看全部工作流运行', 'See all workflow runs on GitHub')}</GitHubLink>}
      </section>
      </div>
      {pull.state === 'open' && <GitHubPullActions key={`${pull.number}:${pull.headSha}:${pull.title}:${pull.body}`} {...props}
        pull={pull} checks={requiredChecks} onRefreshChecks={() => { setRun(undefined); detail.reload(); }}/>}
    </>}
  </section>;
}

type CheckStatus = Omit<GitHubCheck, 'id'>;

function checkRank(check: CheckStatus) {
  const result = check.conclusion || check.status;
  if (['failure', 'error', 'timed_out', 'action_required', 'startup_failure'].includes(result)) return 0;
  return result === 'success' ? 2 : 1;
}

function orderedChecks<T extends GitHubCheck>(checks: T[]) {
  return [...checks].sort((a, b) => checkRank(a) - checkRank(b));
}

function CheckRow({ check, t }: { check: CheckStatus; t: GitHubTranslate }) {
  const labels: Record<string, string> = {
    success: t('通过', 'Passed'), failure: t('失败', 'Failed'), error: t('错误', 'Error'),
    timed_out: t('超时', 'Timed out'), action_required: t('需要处理', 'Action required'),
    startup_failure: t('启动失败', 'Startup failed'), cancelled: t('已取消', 'Cancelled'),
    skipped: t('已跳过', 'Skipped'), neutral: t('中性', 'Neutral'), completed: t('已完成', 'Completed'),
    pending: t('等待中', 'Pending'), queued: t('排队中', 'Queued'), in_progress: t('运行中', 'Running'),
  };
  const result = check.conclusion || check.status;
  const rank = checkRank(check);
  const Icon = rank === 0 ? CircleX : rank === 2 ? CircleCheck
    : ['pending', 'queued', 'in_progress'].includes(result) ? Clock3 : CircleDashed;
  return <>
    <Icon size={15} className="github-check-icon" data-rank={rank}/>
    <span className="github-grow">{check.name}</span>
    <span className="github-check-label" data-rank={rank} title={[check.status, check.conclusion].filter(Boolean).join(' · ')}>
      {labels[result] ?? result}
    </span>
  </>;
}

export function GitHubChecks({ checks, t }: { checks: GitHubCheck[]; t: GitHubTranslate }) {
  const [expanded, setExpanded] = useState(false);
  const passed = checks.filter(check => checkRank(check) === 2).length;
  const fold = passed >= 3;
  const visible = orderedChecks(checks).filter(check => !fold || expanded || checkRank(check) !== 2);
  return checks.length ? <div>
    {!!visible.length && <ul className="github-item-list">{visible.map(check => <li className="github-row" key={check.id}>
      <CheckRow check={check} t={t}/>
    </li>)}</ul>}
    {fold && <button type="button" className="github-source" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <CircleCheck size={14}/>{t(`${passed} 项已通过`, `${passed} passed`)}<DisclosureChevron/>
    </button>}
  </div> : <p className="github-muted">{t('暂无检查记录。', 'No checks returned.')}</p>;
}

function GitHubJobs(props: GitHubFormProps & { pull: GitHubPull; run: GitHubRun }) {
  const { language, pull, run, disabled, prepare } = props;
  const t = githubTranslate(language);
  const jobs = useQuery(props, { kind: 'jobs', number: pull.number, headSha: pull.headSha, runId: run.id, attempt: run.attempt });
  return <section className="github-stack github-jobs" aria-label={t('工作流任务', 'Workflow jobs')}>
    <ReadFeedback reading={jobs} t={t}/>
    <ul className="github-item-list">{orderedChecks(jobs.value?.items ?? []).map(job => <li key={job.id} className="github-stack">
      <div className="github-row"><CheckRow check={job} t={t}/>
        {job.status === 'completed' && job.conclusion && job.conclusion !== 'success' && <button type="button" className="github-button" disabled={disabled}
          onClick={() => prepare({ kind: 'job-rerun', number: pull.number, headSha: pull.headSha, jobId: job.id, runId: job.runId, attempt: job.attempt })}>{t('预览重跑此任务', 'Preview rerun for this job')}</button>}
      </div>
      {job.steps?.some(step => step.conclusion !== 'success') && <ul className="github-item-list">{job.steps.filter(step => step.conclusion !== 'success').map((step, index) =>
        <li className="github-row" key={index}><CheckRow check={step} t={t}/></li>)}</ul>}
    </li>)}</ul>
    {jobs.value?.items.length === 0 && <p className="github-muted">{t('此尝试暂无任务。', 'No jobs returned for this attempt.')}</p>}
    {jobs.value && !jobs.value.complete && <GitHubLink url={pull.url}>{t('在 GitHub 查看全部任务', 'See all jobs on GitHub')}</GitHubLink>}
  </section>;
}

function GitHubPullActions({ pull, language, disabled, prepare, checks, onRefreshChecks }: GitHubFormProps & {
  pull: GitHubPull; checks?: GitHubRequiredChecks; onRefreshChecks(): void;
}) {
  const t = githubTranslate(language);
  const [action, setAction] = useState<'edit' | 'review' | 'merge'>();
  const [title, setTitle] = useState(pull.title);
  const [body, setBody] = useState(pull.body);
  const [review, setReview] = useState<'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'>('COMMENT');
  const [reviewBody, setReviewBody] = useState('');
  const [method, setMethod] = useState<'merge' | 'squash' | 'rebase'>('merge');
  const target = { number: pull.number, headSha: pull.headSha };
  const blocked = pull.mergeableState === 'dirty' ? t('存在合并冲突', 'Merge conflicts')
    : checks?.state === 'failed' ? t('必需检查失败', 'Required checks failed')
    : checks?.state === 'pending' ? t('等待必需检查', 'Waiting for checks')
    : !requiredChecksAllowMerge(checks) ? t('检查未核实', 'Checks unverified')
    : pull.mergeableState === 'behind' ? t('分支落后', 'Branch behind')
    : pull.mergeableState === 'blocked' ? t('仓库限制合并', 'Merge blocked')
    : undefined;
  return <section className="github-stack github-section" aria-label={t('PR 操作', 'Pull request actions')}>
    <div className="github-row">
      {pull.draft && <button type="button" className="github-button" aria-expanded={action === 'edit'} disabled={disabled} onClick={() => setAction(action === 'edit' ? undefined : 'edit')}>{t('编辑草稿 PR', 'Edit draft PR')}</button>}
      <button type="button" className="github-button" aria-expanded={action === 'review'} disabled={disabled} onClick={() => setAction(action === 'review' ? undefined : 'review')}>{t('提交评审', 'Submit review')}</button>
      {pull.draft ? <button type="button" className="github-button" disabled={disabled} onClick={() => prepare({ kind: 'pull-ready', ...target })}>{t('预览转为待评审', 'Preview marking ready for review')}</button>
        : blocked ? <button type="button" className="github-button" disabled={disabled} onClick={onRefreshChecks}>
          <RotateCw size={14}/>{t(`刷新：${blocked}`, `Refresh: ${blocked}`)}</button>
        : <button type="button" className="github-button is-primary" aria-expanded={action === 'merge'} disabled={disabled} onClick={() => setAction(action === 'merge' ? undefined : 'merge')}>
          <GitMerge size={15}/>{t('合并选项', 'Merge options')}<DisclosureChevron/></button>}
    </div>
    {action === 'edit' && pull.draft && <form className="github-stack" onSubmit={event => {
      event.preventDefault(); prepare({ kind: 'pull-update', ...target, title: title.trim(), body });
    }}><TitleBodyFields {...{ title, body, setTitle, setBody, t, disabled }}/><PrepareButton t={t} disabled={disabled || !title.trim()}/></form>}
    {action === 'review' && <form className="github-stack" onSubmit={event => {
      event.preventDefault(); prepare({ kind: 'pull-review', ...target, event: review, body: reviewBody });
    }}>
      <label className="github-field">{t('评审结论', 'Review decision')}
        <DisclosureSelect value={review} disabled={disabled} onChange={event => setReview(event.target.value as typeof review)}>
          <option value="COMMENT">{t('评论', 'Comment')}</option><option value="APPROVE">{t('批准当前 head', 'Approve current head')}</option>
          <option value="REQUEST_CHANGES">{t('请求修改', 'Request changes')}</option>
        </DisclosureSelect>
      </label>
      <label className="github-field">{t('评审正文', 'Review body')}<textarea required={review !== 'APPROVE'} rows={3} value={reviewBody} maxLength={16_000} disabled={disabled} onChange={event => setReviewBody(event.target.value)}/></label>
      <PrepareButton t={t} disabled={disabled || review !== 'APPROVE' && !reviewBody.trim()}/>
    </form>}
    {action === 'merge' && !pull.draft && !blocked && <form className="github-stack" onSubmit={event => {
      event.preventDefault();
      if (!disabled) prepare({ kind: 'pull-merge', ...target, method });
    }}>
      <label className="github-field">{t('合并方式', 'Merge method')}
        <DisclosureSelect value={method} disabled={disabled} onChange={event => setMethod(event.target.value as typeof method)}>
          <option value="merge">{t('合并提交', 'Merge commit')}</option><option value="squash">Squash</option><option value="rebase">Rebase</option>
        </DisclosureSelect>
      </label>
      <p className="github-muted">{t('合并前会按 GitHub 仓库规则复核评审要求和必需检查。', 'DFSC rechecks the repository’s review requirements and required checks before merging.')}</p>
      <PrepareButton t={t} disabled={disabled}/>
    </form>}
  </section>;
}

export function GitHubReleases(props: GitHubFormProps & { onAsset(work: () => Promise<void>): void; assetBusy: boolean }) {
  const { language, disabled } = props;
  const t = githubTranslate(language);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number>();
  const [showCreate, setShowCreate] = useState(false);
  const releases = useQuery(props, { kind: 'releases', page });
  const detail = useQuery(props, selected === undefined ? undefined : { kind: 'release', releaseId: selected });
  return <section className="github-stack">
    <div className="github-row"><h3 className="github-grow">{t('发布', 'Releases')}</h3>
      <RefreshButton t={t} disabled={releases.loading || props.assetBusy} onClick={() => { releases.reload(); detail.reload(); }}/>
      <button type="button" className="github-button" aria-expanded={showCreate} disabled={disabled} onClick={() => setShowCreate(value => !value)}>{t('新建发布草稿', 'New release draft')}</button>
    </div>
    {showCreate && <GitHubReleaseForm {...props}/>}
    <ReadFeedback reading={releases} t={t}/>
    {releases.value?.items.length === 0 && <p className="github-muted">{t('此页无发布记录。', 'No releases on this page.')}</p>}
    {releases.value && <>
      <ul className="github-item-list">{releases.value.items.map(release => <li key={release.id} className="github-row">
        <span className="github-grow"><GitHubLink url={release.url}>{release.title || release.tag}</GitHubLink> · <code>{release.tag}</code> · {release.draft ? t('草稿', 'Draft') : t('已发布', 'Published')}</span>
        <button type="button" className="github-button" aria-expanded={selected === release.id} disabled={props.assetBusy} onClick={() => setSelected(selected === release.id ? undefined : release.id)}>{t('详情', 'Details')}</button>
      </li>)}</ul>
      <Pagination page={page} result={releases.value} setPage={setPage} t={t}/>
    </>}
    <ReadFeedback reading={detail} t={t}/>
    {detail.value && <GitHubReleaseDetail key={`${detail.value.id}:${detail.value.targetSha ?? ''}`} {...props} release={detail.value}/>}
  </section>;
}

function GitHubReleaseForm({ release, language, disabled, prepare }: GitHubFormProps & { release?: GitHubRelease }) {
  const t = githubTranslate(language);
  const [tag, setTag] = useState(release?.tag ?? '');
  const [sha, setSha] = useState(release?.targetSha ?? '');
  const [title, setTitle] = useState(release?.title ?? '');
  const [body, setBody] = useState(release?.body ?? '');
  const [prerelease, setPrerelease] = useState(release?.prerelease ?? false);
  return <form className="github-stack github-section" onSubmit={event => {
    event.preventDefault();
    const values = { tag: tag.trim(), targetSha: sha.trim().toLowerCase(), title: title.trim(), body, prerelease };
    prepare(release ? { kind: 'release-update', releaseId: release.id, ...values } : { kind: 'release-create', ...values });
  }}>
    <h4>{release ? t('编辑发布草稿', 'Edit release draft') : t('新建发布草稿', 'New release draft')}</h4>
    <div className="github-pair">
      <label className="github-field">{t('现有远端 tag', 'Existing remote tag')}<input required maxLength={255} value={tag} disabled={disabled || Boolean(release)} onChange={event => setTag(event.target.value)}/></label>
      <label className="github-field">{t('tag 目标提交 SHA', 'Tag target SHA')}
        <input required maxLength={40} minLength={40} pattern="[A-Fa-f0-9]{40}" spellCheck={false} value={sha} disabled={disabled || Boolean(release?.targetSha)} onChange={event => setSha(event.target.value)}/>
      </label>
    </div>
    <TitleBodyFields {...{ title, body, setTitle, setBody, t, disabled }}/>
    <label className="github-row"><input type="checkbox" checked={prerelease} disabled={disabled} onChange={event => setPrerelease(event.target.checked)}/>{t('预发布', 'Pre-release')}</label>
    <PrepareButton t={t} disabled={disabled || !tag.trim() || !/^[a-f\d]{40}$/i.test(sha) || !title.trim()}/>
  </form>;
}

function GitHubReleaseDetail(props: GitHubFormProps & { release: GitHubRelease; onAsset(work: () => Promise<void>): void }) {
  const { bridge, scope, language, release, disabled, prepare, onAsset } = props;
  const t = githubTranslate(language);
  const [file, setFile] = useState<GitHubFileGrant>();
  const [editing, setEditing] = useState(false);
  const target = release.targetSha ? { releaseId: release.id, tag: release.tag, targetSha: release.targetSha } : undefined;
  return <section className="github-stack github-section" aria-label={t('发布详情', 'Release details')}>
    <h4><GitHubLink url={release.url}>{release.title || release.tag}</GitHubLink></h4>
    <GitHubFacts values={[
      [t('现有远端 tag', 'Existing remote tag'), release.tag],
      [t('tag 目标提交 SHA', 'Tag target SHA'), release.targetSha ? <code>{release.targetSha}</code> : t('未验证', 'Unverified')],
      [t('状态', 'State'), release.draft ? t('草稿', 'Draft') : t('已发布', 'Published')],
      [t('发布类型', 'Release type'), release.prerelease ? t('预发布', 'Pre-release') : t('正式版', 'Stable')],
    ]}/>
    {release.body && <p className="github-text">{release.body}</p>}
    <h4>{t('附件', 'Assets')}</h4>
    {release.assets.length === 0 ? <p className="github-muted">{t('暂无附件。', 'No assets returned.')}</p>
      : <ul className="github-item-list">{release.assets.map(asset => <li key={asset.id}>{asset.name} · {asset.size.toLocaleString()} B{asset.sha256 ? <> · <code>{asset.sha256}</code></> : null}</li>)}</ul>}
    {release.draft && <>
      <div className="github-row">
        <button type="button" className="github-button" aria-expanded={editing} disabled={disabled} onClick={() => setEditing(value => !value)}>{t('编辑草稿', 'Edit draft')}</button>
        <button type="button" className="github-button" disabled={disabled || !target} onClick={() => onAsset(async () => {
          const chosen = await bridge.githubChooseAsset(scope); if (chosen) setFile(chosen);
        })}>{t('选择附件…', 'Choose asset…')}</button>
        <button type="button" className="github-button" disabled={disabled || !target} onClick={() => {
          if (target) prepare({ kind: 'release-publish', ...target });
        }}>{t('预览发布', 'Preview publication')}</button>
      </div>
      {file && target && <div className="github-row">
        <span className="github-grow">{file.name} · {file.size.toLocaleString()} B · <code>{file.sha256}</code></span>
        <button type="button" className="github-button" disabled={disabled} onClick={() => setFile(undefined)}>{t('取消选择', 'Clear selection')}</button>
        <button type="button" className="github-button" disabled={disabled} onClick={() => prepare({ kind: 'release-asset', ...target, assetGrant: file.id })}>{t('预览上传', 'Preview upload')}</button>
      </div>}
      {editing && <GitHubReleaseForm {...props} release={release}/>}
    </>}
  </section>;
}
