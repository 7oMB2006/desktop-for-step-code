import { useEffect, useState } from 'react';
import { GitBranch, RefreshCw, X } from 'lucide-react';
import type { RepositoryStatusEntry, RepositoryWorkbenchStatus } from './contracts';
import './git-workbench-panel.css';

function GitFileList({ label, entries, total, remaining }: {
  label: string; entries: RepositoryStatusEntry[]; total: number; remaining: (count: number) => string;
}) {
  return <section className="git-workbench-list" aria-label={label}>
    <h3>{label} <span>{total}</span></h3>
    {entries.length > 0 && <ul>{entries.map(entry => (
      <li key={entry.path}>
        <code>{entry.code}</code>
        <span>{entry.originalPath && <><bdi>{entry.originalPath}</bdi>{' → '}</>}<bdi>{entry.path}</bdi></span>
      </li>
    ))}</ul>}
    {total > entries.length && <p>{remaining(total - entries.length)}</p>}
  </section>;
}

export function GitWorkbenchPanel({ runtimeId, overlay, busy, language, onClose }: {
  runtimeId: string; overlay: boolean; busy: boolean; language: 'zh' | 'en'; onClose: () => void;
}) {
  const zh = language === 'zh';
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{ result?: RepositoryWorkbenchStatus; pending: boolean }>({ pending: true });

  useEffect(() => {
    if (busy) return;
    let current = true;
    setState({ pending: true });
    void (async () => {
      try {
        const bridge = window.desktop;
        const result = bridge ? await bridge.repositoryStatus(runtimeId) : { state: 'unavailable' as const };
        if (current) setState({ result, pending: false });
      } catch {
        if (current) setState({ result: { state: 'failed' }, pending: false });
      }
    })();
    return () => { current = false; };
  }, [busy, refresh, runtimeId]);

  const result = state.result?.state === 'ready' ? state.result : undefined;
  const message = busy ? (zh ? '会话忙碌，结束后更新状态。' : 'Waiting for this session before refreshing.')
    : state.pending ? (zh ? '正在读取仓库状态…' : 'Reading repository status…')
    : state.result?.state === 'not-git' ? (zh ? '当前会话目录不属于 Git 仓库。' : 'This session is not in a Git repository.')
    : state.result?.state === 'unavailable' ? (zh ? '此电脑上的 Git 不可用。' : 'Git is unavailable on this computer.')
    : !result ? (zh ? '无法读取仓库状态。请刷新重试。' : 'Could not read repository status. Try refreshing.') : undefined;
  const remaining = (count: number) => zh ? `另有 ${count} 个文件未显示` : `${count} more files not shown`;
  return <div className={`review-track is-open${overlay ? ' is-overlay' : ''}`}>
    <aside className="review-panel right-inspector-surface git-workbench-panel" id="git-panel" aria-label="Git">
      <header className="review-header right-panel-header">
        <h2>Git</h2>
        <button type="button" className="icon-button" disabled={busy || state.pending}
          aria-label={zh ? '刷新 Git 状态' : 'Refresh Git status'} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15}/></button>
        <button type="button" className="icon-button" aria-label={zh ? '关闭 Git' : 'Close Git'} onClick={onClose}><X size={16}/></button>
      </header>
      <div className="review-scroll git-workbench-body" aria-busy={state.pending && !busy}>
        {message && <p role="status">{message}</p>}
        {!busy && result && <>
          <div className="git-workbench-location">
            <GitBranch size={16} aria-hidden="true"/>
            <div>
              <strong>{result.branch ?? (zh ? '游离 HEAD' : 'Detached HEAD')}</strong>
              <p><bdi>{result.worktreeName}</bdi>{result.linkedWorktree ? (zh ? ' · 关联工作树' : ' · Linked worktree') : ''}</p>
              {result.head ? <code>{result.head.slice(0, 8)}</code> : <small>{zh ? '尚无提交' : 'No commits yet'}</small>}
            </div>
          </div>
          {result.upstream && <p className="git-workbench-upstream">
            {zh ? '本地记录的上游：' : 'Locally known upstream: '}<bdi>{result.upstream}</bdi>
            {result.ahead !== null && result.behind !== null && <span> · {zh
              ? `领先 ${result.ahead}，落后 ${result.behind}`
              : `Ahead ${result.ahead}, behind ${result.behind}`}</span>}
          </p>}
          {result.conflicts.length > 0 && <GitFileList label={zh ? '冲突' : 'Conflicts'} entries={result.conflicts} total={result.totals.conflicts} remaining={remaining}/>}
          <GitFileList label={zh ? '已暂存' : 'Staged'} entries={result.staged} total={result.totals.staged} remaining={remaining}/>
          <GitFileList label={zh ? '未暂存' : 'Unstaged'} entries={result.unstaged} total={result.totals.unstaged} remaining={remaining}/>
          <GitFileList label={zh ? '未跟踪' : 'Untracked'} entries={result.untracked} total={result.totals.untracked} remaining={remaining}/>
        </>}
      </div>
    </aside>
  </div>;
}
