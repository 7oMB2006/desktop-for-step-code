import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FilePreview } from './TurnChanges';
import type { GitHistoryChanges, GitHistoryCommit, GitHistoryPage } from './git-history';
import { layoutGitHistory } from './git-history';
import type { GitWorkbenchScope } from './git-workbench-scope';
import type { DiffLayout } from './panel-preferences';
import type { GitHubBridge, GitHubPRLabel, GitHubScope } from './github-contract';
import './git-history.css';

const columnWidth = 132;
const laneHeight = 80;
const labelHeight = 36;

export function GitHistory({ scope, language, refresh, layout, onError, currentHead, commitLabel }: {
  scope: GitWorkbenchScope; language: 'zh' | 'en'; refresh: number; layout: DiffLayout;
  onError: (message: string) => void;
  currentHead: string | null;
  commitLabel?: (commit: GitHistoryCommit) => ReactNode;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [history, setHistory] = useState<GitHistoryPage>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'graph' | 'list'>('graph');
  const [selected, setSelected] = useState('');
  const sequence = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const scrollTo = useRef<number | 'end'>('end');
  const commits = history?.commits;
  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop) return;
    const request = ++sequence.current;
    setHistory(undefined); setSelected(''); setError(''); setBusy(true);
    scrollTo.current = 'end';
    void desktop.repositoryGitHistory(scope).then(page => {
      if (request !== sequence.current) return;
      const index = page.commits.findIndex(commit => commit.sha === currentHead);
      if (index > 0) scrollTo.current = Math.max(0, (index - 2) * columnWidth);
      setHistory(page); setSelected(page.commits[Math.max(0, index)]?.sha ?? '');
    }).catch(() => {
      if (request === sequence.current) setError(language === 'zh' ? '无法读取 Git 历史。' : 'Could not read Git history.');
    }).finally(() => { if (request === sequence.current) setBusy(false); });
    return () => { sequence.current++; };
  }, [scope, refresh, language, currentHead]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (element && commits?.length) element.scrollLeft = scrollTo.current === 'end'
      ? element.scrollWidth : element.scrollWidth - element.clientWidth - scrollTo.current;
  }, [commits, mode]);

  async function more() {
    const desktop = window.desktop;
    if (!desktop || !history?.next || busy) return;
    const request = ++sequence.current;
    const element = viewport.current;
    if (element) scrollTo.current = element.scrollWidth - element.clientWidth - element.scrollLeft;
    setBusy(true); setError('');
    try {
      const page = await desktop.repositoryGitHistory(scope, history.next);
      if (request === sequence.current) setHistory({ ...page, commits: [...history.commits, ...page.commits] });
    } catch {
      if (request === sequence.current) setError(t('历史可能已更新，请刷新后继续。', 'History may have changed. Refresh to continue.'));
    } finally { if (request === sequence.current) setBusy(false); }
  }

  const commit = commits?.find(item => item.sha === selected);
  return <section className="git-history" aria-label={t('开发历史', 'Development history')} aria-busy={busy}>
    <div className="git-history-toolbar" role="group" aria-label={t('历史视图', 'History view')}>
      <button type="button" aria-pressed={mode === 'graph'} onClick={() => { scrollTo.current = 'end'; setMode('graph'); }}>{t('开发图', 'Graph')}</button>
      <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>{t('提交列表', 'Commit list')}</button>
      {history?.next && <button type="button" disabled={busy} onClick={() => void more()}>{t('加载更早提交', 'Load older commits')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {history?.shallow && <p role="status">{t('浅克隆，部分父提交不在本地。', 'Shallow clone. Some parent commits are unavailable locally.')}</p>}
    {history?.truncated && !history.next && <p role="status">{t('已达到历史浏览上限。', 'History browsing limit reached.')}</p>}
    {!commits?.length && !error && <p role="status">{busy ? t('正在读取历史…', 'Reading history…') : t('尚无提交。', 'No commits yet.')}</p>}
    {commits && commits.length > 0 && (mode === 'graph'
      ? <div className="git-history-viewport" ref={viewport} tabIndex={0} aria-label={t('从左到右浏览开发图', 'Browse development graph from left to right')}>
        <CommitGraph commits={commits} selected={selected} choose={setSelected}/>
      </div>
      : <ul className="git-history-list">{commits.map(item => <li key={item.sha}>
        <button type="button" aria-pressed={item.sha === selected} onClick={() => setSelected(item.sha)}>
          <code>{item.sha.slice(0, 8)}</code> <bdi>{item.subject}</bdi> <small><bdi>{item.author}</bdi></small>
        </button>
        <small>{item.parents.map(sha => sha.slice(0, 8)).join(' · ')}</small>
      </li>)}</ul>)}
    {commit && <CommitDetails key={commit.sha} commit={commit} scope={scope} language={language} layout={layout} onError={onError}
      label={commitLabel?.(commit)}/>}
  </section>;
}

function CommitGraph({ commits, selected, choose }: { commits: GitHistoryCommit[]; selected: string; choose: (sha: string) => void }) {
  const { nodes, edges, lanes } = useMemo(() => layoutGitHistory(commits), [commits]);
  const x = (column: number) => column * columnWidth + columnWidth / 2;
  const y = (lane: number) => lane * laneHeight + laneHeight / 2;
  const width = commits.length * columnWidth;
  const height = lanes * laneHeight + labelHeight;
  return <div className="git-history-graph" style={{ width, height }}>
    <svg width={width} height={height} aria-hidden="true">
      {edges.map(({ child, parent, sha }, index) => {
        const startX = x(child.column), startY = y(child.lane);
        const endX = parent ? x(parent.column) : Math.max(2, startX - columnWidth / 2 + 3);
        const endY = parent ? y(parent.lane) : startY;
        const bend = startX - Math.min(28, (startX - endX) / 2);
        return <path key={`${child.sha}:${sha}:${index}`} className={parent ? undefined : 'is-boundary'}
          d={`M ${startX} ${startY} H ${bend} L ${endX} ${endY}`}/>;
      })}
    </svg>
    {[...nodes].reverse().map(node => <button key={node.sha} className="git-history-node" type="button"
      style={{ left: x(node.column), top: y(node.lane) }} aria-pressed={node.sha === selected}
      title={[node.subject, node.author, ...node.refs.map(ref => ref.name)].join(' · ')}
      onClick={() => choose(node.sha)}>
      <span aria-hidden="true"/>
      <code>{node.sha.slice(0, 8)}</code>
      {node.refs.length > 0 && <bdi>{node.refs[0].name}{node.refs.length > 1 ? ` +${node.refs.length - 1}` : ''}</bdi>}
    </button>)}
  </div>;
}

function CommitDetails({ commit, scope, language, layout, onError, label }: {
  commit: GitHistoryCommit; scope: GitWorkbenchScope; language: 'zh' | 'en'; layout: DiffLayout;
  onError: (message: string) => void; label?: ReactNode;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [parent, setParent] = useState(commit.parents[0]);
  const [file, setFile] = useState<string>();
  const [details, setDetails] = useState<GitHistoryChanges>();
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop) return;
    let current = true;
    setFailure(false);
    setDetails(previous => previous?.parent === (parent ?? null) ? { ...previous, diff: undefined } : undefined);
    void desktop.repositoryGitCommit(scope, commit.sha, parent, file).then(value => {
      if (current) setDetails(value);
    }).catch(() => { if (current) setFailure(true); });
    return () => { current = false; };
  }, [scope, commit.sha, parent, file]);

  const patch = details?.diff;
  const shortReason = patch?.reason === 'sensitive' ? t('敏感内容已隐藏。', 'Sensitive content is hidden.')
    : patch?.reason === 'binary' ? t('二进制文件。', 'Binary file.')
    : patch?.reason === 'too-large' ? t('变更超出预览限制。', 'Change exceeds the preview limit.')
    : t('无文本差异可预览。', 'No text diff available.');
  return <section className="git-history-details">
    <h3><bdi>{commit.subject || t('无标题', 'Untitled commit')}</bdi></h3>
    <p><bdi>{commit.author}</bdi> · <time dateTime={commit.authoredAt}>{commit.authoredAt.slice(0, 10)}</time></p>
    <p><code title={commit.sha}>{commit.sha.slice(0, 12)}</code></p>
    {commit.refs.length > 0 && <ul className="git-history-refs">{commit.refs.map(ref => <li key={`${ref.kind}:${ref.name}`}>
      <small>{ref.kind === 'tag' ? t('标签', 'Tag') : ref.kind === 'branch' ? t('分支', 'Branch') : t('远端分支', 'Remote branch')}</small>
      <bdi>{ref.name}</bdi>
    </li>)}</ul>}
    {label}
    {commit.parents.length > 1 && <label>{t('对比父提交', 'Compare with parent')}
      <select value={parent} onChange={event => { setFile(undefined); setParent(event.target.value); }}>
        {commit.parents.map((sha, i) => <option key={sha} value={sha}>{i + 1} · {sha.slice(0, 12)}</option>)}
      </select>
    </label>}
    {details?.boundary && <p role="status">{t('父提交不在本地，无法显示此差异。', 'Parent is unavailable locally. Its diff cannot be shown.')}</p>}
    {details?.truncated && <p role="status">{t('仅显示前 200 个变更文件。', 'Showing the first 200 changed files.')}</p>}
    {details && !details.boundary && !details.files.length && <p>{t('没有文件变更。', 'No file changes.')}</p>}
    {failure && <p role="alert">{t('无法读取此提交的变更。', 'Could not read changes for this commit.')}</p>}
    {!failure && (!details || (file && !patch)) && <p role="status">{t('正在读取差异…', 'Reading diff…')}</p>}
    {details && details.files.length > 0 && <ul className="git-history-files">{details.files.map(entry => <li key={entry.path}>
      <button type="button" aria-expanded={file === entry.path} onClick={() => setFile(file === entry.path ? undefined : entry.path)}>
        <code>{entry.code}</code> <bdi>{entry.path}</bdi>
      </button>
    </li>)}</ul>}
    {file && patch?.path === file && (patch.rows.length
      ? <FilePreview layout={layout} language={language} onError={onError}
        file={{ ...patch, edits: [{ id: file, added: patch.added, removed: patch.removed, rows: patch.rows }] }}/>
      : <p role="status">{shortReason}</p>)}
  </section>;
}

export function GitHistoryGitHubLabel({ bridge, scope, commitSha }: { bridge: GitHubBridge; scope: GitHubScope; commitSha: string }) {
  const [labels, setLabels] = useState<GitHubPRLabel[]>([]);
  useEffect(() => {
    if (commitSha.length !== 40) return;
    let active = true;
    void bridge.githubRead({ scope, query: { kind: 'related', shas: [commitSha] } }).then(value => {
      if (active) setLabels(value.filter(label => label.sha === commitSha
        && /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+$/.test(label.url)));
    }).catch(() => {});
    return () => { active = false; };
  }, [bridge, scope, commitSha]);
  return labels.length > 0 && <ul className="git-history-refs">{labels.map(label => <li key={label.url}>
    <a href={label.url} target="_blank" rel="noopener noreferrer">#{label.number} <bdi>{label.title}</bdi></a>
  </li>)}</ul>;
}
