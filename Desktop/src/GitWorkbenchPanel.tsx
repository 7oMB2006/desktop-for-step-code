import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Folder, GitBranch, Minus, Plus, RefreshCw, UserRound, X } from 'lucide-react';
import type { GitHubScope } from './github-contract';
import { gitHubError, useGitHubRead } from './github-workspace-ui';
import type { RepositoryFileDiff, RepositoryStatusEntry, RepositoryStatusGroup, RepositoryWorkbenchStatus } from './contracts';
import type { GitWorkbenchScope } from './git-workbench-scope';
import { gitTemplateDefaults, type GitTemplateContext, type GitTemplateValues } from './git-preferences';
import type { GitWorkbenchApproval, GitWorkbenchDetails, GitWorkbenchDiff, GitWorkbenchOperation, GitWorkbenchResult } from './git-workbench-contracts';
import type { DiffLayout } from './panel-preferences';
import type { RightPanelWidth } from './RightPanelWidthControl';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { RightPanelWidthControl } from './RightPanelWidthControl';
import { DisclosureChevron } from './DisclosureChevron';
import { DisclosureSelect } from './DisclosureSelect';
import { FilePreview } from './TurnChanges';
import './git-workbench-panel.css';

export type GitWorkbenchReadyStatus = Extract<RepositoryWorkbenchStatus, { state: 'ready' }>;
type GitPane = 'workspace' | 'branches' | 'history';
type Language = 'zh' | 'en';
type Translate = (zh: string, en: string) => string;
type SelectPath = { group: RepositoryStatusGroup; path: string };
type Execute = (operation: GitWorkbenchOperation) => void;

function visibleValue(value: string) {
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

function bridgeError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  return error.message.replace(/^Error invoking remote method '[\w:]+'\s*:\s*(?:Error:\s*)?/, '') || fallback;
}

function GitPath({ entry }: { entry: RepositoryStatusEntry }) {
  return <span className="git-workbench-path">
    {entry.originalPath && <><bdi>{visibleValue(entry.originalPath)}</bdi>{' → '}</>}
    <bdi>{visibleValue(entry.path)}</bdi>
  </span>;
}

function GitGuidance({ paths, language }: { paths: string[]; language: Language }) {
  return <div className="git-workbench-guidance">
    <span>{language === 'zh' ? '仓库约定' : 'Repository guidance'}</span>
    <ul>{paths.map(path => <li key={path}><code><bdi>{visibleValue(path)}</bdi></code></li>)}</ul>
  </div>;
}

function GitPatch({ path, patch, layout, language, onError, change }: {
  path: string; patch?: RepositoryFileDiff & Partial<Pick<GitWorkbenchDiff, 'hunks'>>;
  layout: DiffLayout; language: Language; onError: (error: string) => void;
  change?: { label: string; disabled: boolean; run: (id: string) => void };
}) {
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  if (!patch) return <p className="review-preview-state" role="status">{t('正在读取差异…', 'Reading diff…')}</p>;
  const unsupported = patch.reason && ({
    binary: t('二进制文件。', 'Binary file.'),
    'too-large': t('差异超过预览上限。', 'Diff exceeds preview limits.'),
    unsupported: t('无法预览此文件或变更类型。', 'This file or change type cannot be previewed.'),
    'no-text-change': t('没有可预览的文本变更。', 'No text changes to preview.'),
    changed: t('文件已变化，请刷新。', 'File changed. Refresh to try again.'),
    sensitive: t('敏感文件的内容已隐藏。', 'Sensitive content is hidden.'),
  } satisfies Record<NonNullable<RepositoryFileDiff['reason']>, string>)[patch.reason];
  const render = (rows: RepositoryFileDiff['rows'], id: string, added: number, removed: number) => {
    const safePath = visibleValue(path);
    return <FilePreview key={id} language={language} layout={layout} onError={onError}
      file={{ path: safePath, added, removed, edits: [{ id, added, removed, rows }] }}/>;
  };
  if (!patch.rows.length) {
    return <p className="review-preview-state">{unsupported ?? t('没有文本差异。', 'No text diff.')}</p>;
  }
  if (!change || !patch.hunks?.length) return render(patch.rows, path, patch.added, patch.removed);
  return <div className="git-workbench-hunks">{patch.hunks.map((hunk, index) => {
    const rows = patch.rows.slice(hunk.rowStart, hunk.rowStart + hunk.rowCount);
    return <section key={hunk.id}>
      {render(rows, hunk.id, rows.filter(row => row.kind === 'add').length, rows.filter(row => row.kind === 'remove').length)}
      <button type="button" className="git-workbench-hunk-button" disabled={change.disabled}
        onClick={() => change.run(hunk.id)}>{change.label} {index + 1}</button>
    </section>;
  })}</div>;
}

function GitFileDiff({ selection, scope, revision, disabled, language, layout, execute, onError }: {
  selection: SelectPath; scope: GitWorkbenchScope; revision: number; disabled: boolean; language: Language; layout: DiffLayout;
  execute: Execute; onError: (error: string) => void;
}) {
  const { group, path } = selection;
  const [snapshot, setSnapshot] = useState<{ patch?: GitWorkbenchDiff; failed?: boolean }>({});
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  useEffect(() => {
    const desktop = window.desktop;
    let active = true;
    setSnapshot({});
    void desktop?.repositoryGitDiff(scope, group, path)
      .then(patch => { if (active) setSnapshot({ patch }); })
      .catch(() => { if (active) setSnapshot({ failed: true }); });
    return () => { active = false; };
  }, [scope, group, path, revision]);
  if (snapshot.failed) return <p className="review-preview-state" role="alert">{t('无法读取差异。请刷新后重试。', 'Could not read the diff. Refresh to try again.')}</p>;
  const staged = group === 'staged';
  const change = group === 'staged' || group === 'unstaged' ? {
    label: staged ? t('取消暂存块', 'Unstage hunk') : t('暂存块', 'Stage hunk'),
    disabled,
    run: (hunkId: string) => execute({ kind: staged ? 'unstage-hunk' : 'stage-hunk', path, hunkId }),
  } : undefined;
  return <GitPatch path={path} patch={snapshot.patch} language={language} layout={layout} onError={onError} change={change}/>;
}

function UntrackedFolder({ path, scope, language, row }: {
  path: string; scope: GitWorkbenchScope; language: Language; row: (entry: RepositoryStatusEntry) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<RepositoryStatusEntry[]>([]);
  const [offset, setOffset] = useState(0);
  const [next, setNext] = useState<number>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const zh = language === 'zh';
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    void window.desktop!.repositoryUntrackedChildren(scope, path, offset).then(page => {
      if (!current) return;
      setEntries(previous => [...new Map([...previous, ...page.entries].map(item => [item.path, item])).values()]);
      setNext(page.next);
    }).catch(() => { if (current) setFailed(true); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [open, offset, path, scope]);
  return <li>
    <button type="button" className="git-workbench-file-trigger" aria-expanded={open} onClick={() => {
      setOpen(!open);
      setOffset(0);
      setNext(undefined);
      setEntries([]);
    }}>
      <Folder size={15}/><bdi className="git-workbench-path">{visibleValue(path)}</bdi><DisclosureChevron/>
    </button>
    {open && <div className="git-folder-children">
      <ul>{entries.map(row)}</ul>
      {loading ? <small role="status">{zh ? '正在读取目录…' : 'Reading folder…'}</small>
        : failed ? <small role="alert">{zh ? '无法读取目录，请刷新重试。' : 'Could not read folder. Refresh to retry.'}</small>
        : next !== undefined ? <button type="button" onClick={() => setOffset(next)}>{zh ? '加载更多' : 'Load more'}</button>
        : !entries.length && <small>{zh ? '没有未跟踪文件' : 'No untracked files'}</small>}
    </div>}
  </li>;
}

function GitWorkingFiles({ status, scope, language, disabled, revision, layout, execute, onError }: {
  status: GitWorkbenchReadyStatus; scope: GitWorkbenchScope; language: Language; disabled: boolean; revision: number;
  layout: DiffLayout; execute: Execute; onError: (error: string) => void;
}) {
  const [selection, setSelection] = useState<SelectPath>();
  const diffId = useId();
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  const groups: Array<{ group: RepositoryStatusGroup; label: string; detail?: string }> = [
    { group: 'conflicts', label: t('冲突', 'Conflicts'), detail: t('请解决冲突，再暂存已解决的文件。', 'Resolve conflicts before staging resolved files.') },
    { group: 'staged', label: t('已暂存', 'Staged'), detail: t('索引与 HEAD 的差异', 'Index compared with HEAD') },
    { group: 'unstaged', label: t('未暂存', 'Unstaged'), detail: t('工作树与索引的差异', 'Worktree compared with index') },
    { group: 'untracked', label: t('未跟踪', 'Untracked') },
  ];
  return <div className="git-workbench-groups">{groups.map(({ group, label, detail }) => {
    const total = status.totals[group];
    if (group === 'conflicts' && !total) return null;
    const staged = group === 'staged';
    const Icon = staged ? Minus : Plus;
    const row = (entry: RepositoryStatusEntry): ReactNode => {
        if (group === 'untracked' && entry.path.endsWith('/'))
          return <UntrackedFolder key={`${revision}:${entry.path}`} path={entry.path} scope={scope} language={language} row={row}/>;
        const selected = selection?.group === group && selection.path === entry.path;
        const path = visibleValue(entry.path);
        const action = staged ? t('取消暂存', 'Unstage') : t('暂存', 'Stage');
        return <li key={entry.path}>
          <div className="git-workbench-file-row">
            <button type="button" className="git-workbench-file-trigger" aria-expanded={selected}
              aria-controls={selected ? diffId : undefined}
              aria-label={`${t('预览差异', 'Preview diff')} ${path}`}
              onClick={() => setSelection(selected ? undefined : { group, path: entry.path })}>
              <code className={`git-workbench-badge is-${group}`}>{entry.code}</code>
              <GitPath entry={entry}/><DisclosureChevron/>
            </button>
            <button type="button" className="icon-button git-workbench-file-action" disabled={disabled}
              aria-label={`${action} ${path}`} data-tooltip={action}
              onClick={() => execute({ kind: staged ? 'unstage-file' : 'stage-file', path: entry.path })}><Icon size={15}/></button>
          </div>
          {selected && <div id={diffId} className="git-workbench-inline-diff">
            <GitFileDiff key={`${group}:${entry.path}:${revision}`} selection={{ group, path: entry.path }}
              scope={scope} revision={revision} disabled={disabled} language={language} layout={layout} execute={execute} onError={onError}/>
          </div>}
        </li>;
    };
    return <section key={group} className="git-workbench-list" aria-label={label}>
      <header><h3>{label} <span>{total}</span></h3>{detail && (group !== 'conflicts' || total > 0) && <small>{detail}</small>}</header>
      {status[group].length > 0 && <ul>{status[group].map(row)}</ul>}
      {total > status[group].length && <p>{t(`另有 ${total - status[group].length} 项未显示。`, `${total - status[group].length} more items not shown.`)}</p>}
    </section>;
  })}</div>;
}

function GitCommitForm({ message, onMessage, disabled, canPreview, execute, language }: {
  message: string; onMessage: (value: string) => void; disabled: boolean; canPreview: boolean; execute: Execute; language: Language;
}) {
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  return <form className="git-workbench-form git-workbench-commit-form" onSubmit={event => {
    event.preventDefault();
    if (!disabled && canPreview && message.trim()) execute({ kind: 'commit', message });
  }}>
    <label>{t('提交消息', 'Commit message')}
      <textarea spellCheck={false} rows={3} value={message} onChange={event => onMessage(event.target.value)} disabled={disabled}/></label>
    <button type="submit" className="primary" disabled={disabled || !canPreview || !message.trim()}>{t('预览提交', 'Preview commit')}</button>
  </form>;
}

function FrozenFilePatch({ scope, approvalId, path, language, layout, onError }: {
  scope: GitWorkbenchScope; approvalId: string; path: string; language: Language; layout: DiffLayout; onError: (error: string) => void;
}) {
  const [patch, setPatch] = useState<RepositoryFileDiff>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void window.desktop?.repositoryGitPreviewDiff(scope, approvalId, path)
      .then(value => { if (active) setPatch(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [approvalId, path, scope]);
  return failed ? <p className="review-preview-state" role="alert">{language === 'zh' ? '无法读取这次提交预览。' : 'This commit preview is unavailable.'}</p>
    : <GitPatch path={path} patch={patch} language={language} layout={layout} onError={onError}/>;
}

function GitCommitReview({ approval, message, scope, language, layout, disabled, onClose, onApply, onError }: {
  approval: GitWorkbenchApproval & { commit: NonNullable<GitWorkbenchApproval['commit']> };
  message: string; scope: GitWorkbenchScope; language: Language; layout: DiffLayout; disabled: boolean;
  onClose: () => void; onApply: () => void; onError: (error: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [selected, setSelected] = useState<string>();
  const { commit } = approval;
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} className="git-workbench-commit-review" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => event.stopPropagation()}>
    <header><h2 id={id}>{t('提交预览', 'Commit preview')}</h2><button type="button" className="icon-button"
      aria-label={t('关闭提交预览', 'Close commit preview')} onClick={onClose}><X size={16}/></button></header>
    <div className="git-workbench-commit-content">
      <dl className="git-workbench-facts">
        <dt>{t('分支', 'Branch')}</dt><dd><bdi>{commit.branch ? visibleValue(commit.branch) : t('游离 HEAD', 'Detached HEAD')}</bdi></dd>
        <dt>{t('作者', 'Author')}</dt><dd><bdi>{visibleValue(commit.author)}</bdi></dd>
        <dt>{t('提交者', 'Committer')}</dt><dd><bdi>{visibleValue(commit.committer)}</bdi></dd>
        <dt>{t('索引树', 'Index tree')}</dt><dd><code>{commit.tree}</code></dd>
      </dl>
      <pre className="git-workbench-commit-message">{message}</pre>
      <p className="git-workbench-commit-scope">{t(`确认后将提交下列全部 ${commit.files.length} 个暂存文件。`,
        `Confirm to commit all ${commit.files.length} staged files below.`)}</p>
      <ul className="git-workbench-commit-files">{commit.files.map(entry => <li key={entry.path}>
        <button type="button" className="git-workbench-file-trigger" aria-expanded={selected === entry.path}
          aria-controls={selected === entry.path ? `${id}-diff` : undefined}
          onClick={() => setSelected(value => value === entry.path ? undefined : entry.path)}>
          <code className="git-workbench-badge is-staged">{entry.code}</code><GitPath entry={entry}/><DisclosureChevron/>
        </button>
        {selected === entry.path && <div id={`${id}-diff`} className="git-workbench-inline-diff">
          <FrozenFilePatch key={entry.path} scope={scope} approvalId={approval.id} path={entry.path}
            language={language} layout={layout} onError={onError}/>
        </div>}
      </li>)}</ul>
    </div>
    <footer>
      <button type="button" autoFocus onClick={onClose}>{t('取消', 'Cancel')}</button>
      <button type="button" className="primary" onClick={onApply} disabled={disabled}>{t('提交全部暂存文件', 'Commit all staged files')}</button>
    </footer>
  </dialog>;
}

function GitBranches({ status, details, branchName, disabled, execute, language }: {
  status?: GitWorkbenchReadyStatus; details: GitWorkbenchDetails; branchName?: string; disabled: boolean; execute: Execute; language: Language;
}) {
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  const [name, setName] = useState<string>();
  const [switchBranch, setSwitchBranch] = useState('');
  const [selectedRemote, setSelectedRemote] = useState('');
  const [destination, setDestination] = useState<string>();
  const branch = name ?? branchName ?? '';
  const remote = details.remotes.find(item => item.name === (selectedRemote || details.upstream?.remote)) ?? details.remotes[0];
  const upstream = details.upstream;
  const upstreamTarget = upstream && upstream.remote === remote?.name ? upstream.branch.replace(/^refs\/heads\//, '') : undefined;
  const pushBranch = destination ?? upstreamTarget ?? status?.branch ?? '';
  const occupied = details.branches.find(item => item.name === switchBranch)?.checkedOutAt;
  const usableBranches = details.branches.filter(item => item.name !== status?.branch);
  const missingTrees = details.unavailable?.includes('worktrees');
  const trackedChanges = status && status.totals.staged + status.totals.unstaged + status.totals.conflicts > 0;
  return <>
    <section className="git-workbench-property-section">
      <h3>{t('本地分支', 'Local branches')}</h3>
      {details.unavailable?.includes('branches') ? <p role="status">{t('无法读取本地分支。', 'Could not read local branches.')}</p>
        : status && <form className="git-workbench-form git-workbench-inline-form" onSubmit={event => {
        event.preventDefault();
        if (!disabled && status.head && branch.trim()) execute({ kind: 'create-branch', branch });
      }}>
        <label>{t('新分支名', 'New branch name')}<input spellCheck={false} value={branch} disabled={disabled}
          onChange={event => setName(event.target.value)}/></label>
        <button type="submit" disabled={disabled || !status.head || !branch.trim()}>{t('创建分支', 'Create branch')}</button>
      </form>}
      {status && !status.head && <p>{t('首次提交后即可从该提交创建分支。', 'Create a branch from HEAD after the first commit.')}</p>}
      {usableBranches.length > 0 && <form className="git-workbench-form git-workbench-inline-form" onSubmit={event => {
        event.preventDefault();
        if (!disabled && !missingTrees && !occupied && !trackedChanges && switchBranch) execute({ kind: 'switch-branch', branch: switchBranch });
      }}>
        <label>{t('要切换的分支', 'Branch to switch to')}
          <DisclosureSelect value={switchBranch} onChange={event => setSwitchBranch(event.target.value)} disabled={disabled && !!status}>
            <option value="" disabled>{t('选择分支', 'Select a branch')}</option>
            {usableBranches.map(item => <option key={item.name} value={item.name}>{visibleValue(item.name)}</option>)}
          </DisclosureSelect>
        </label>
        <button type="submit" disabled={disabled || missingTrees || !switchBranch || Boolean(occupied) || trackedChanges}>{t('切换分支', 'Switch branch')}</button>
      </form>}
      {occupied && <p>{t('该分支已在此工作树中检出', 'This branch is already checked out in')} <bdi>{visibleValue(occupied)}</bdi></p>}
      {trackedChanges && usableBranches.length > 0 && <p>{t('处理已跟踪文件的改动后可切换分支。', 'Resolve tracked changes before switching branches.')}</p>}
    </section>
    <section className="git-workbench-property-section">
      <h3>{t('工作树', 'Worktrees')} {!missingTrees && <span>{details.worktrees.length}</span>}</h3>
      {missingTrees && <p role="status">{t('无法核对工作树占用情况，暂不能切换分支。', 'Could not verify worktree occupancy. Branch switching is unavailable.')}</p>}
      <ul className="git-workbench-worktrees">{details.worktrees.map(worktree => <li key={worktree.path}>
        <GitBranch size={13} aria-hidden="true"/>
        <div><strong><bdi>{worktree.branch ? visibleValue(worktree.branch) : t('游离 HEAD', 'Detached HEAD')}</bdi></strong>
          {worktree.path === details.root && <small>{t('当前', 'Current')}</small>}
          <div><bdi>{visibleValue(worktree.path)}</bdi></div>
        </div>
      </li>)}</ul>
    </section>
    {status && <section className="git-workbench-property-section">
      <h3>{t('远端同步', 'Remote sync')}</h3>
      {details.unavailable?.includes('remotes') ? <p role="status">{t('无法读取远端配置。', 'Could not read remote configuration.')}</p>
        : !remote ? <p>{t('此仓库尚未配置远端。', 'This repository has no configured remotes.')}</p> :
        <div className="git-workbench-form">
          <label>{t('远端', 'Remote')}
            <DisclosureSelect value={remote.name} disabled={disabled} onChange={event => {
              setSelectedRemote(event.target.value);
              setDestination(undefined);
            }}>{details.remotes.map(item => <option key={item.name} value={item.name}>{visibleValue(item.name)}</option>)}</DisclosureSelect>
          </label>
          <dl className="git-workbench-facts">
            <dt>Fetch</dt><dd><bdi>{visibleValue(remote.fetchUrl)}</bdi></dd>
            <dt>Push</dt><dd><bdi>{visibleValue(remote.pushUrl)}</bdi></dd>
            <dt>{t('推送身份', 'Push identity')}</dt><dd>{
              remote.transport === 'https' ? t('由 Git HTTPS 凭据配置决定', 'Determined by Git HTTPS credentials')
                : remote.transport === 'ssh' ? t('由本机 SSH 配置决定', 'Determined by local SSH configuration')
                  : remote.transport === 'local' ? t('本地路径', 'Local path') : t('由 Git 传输配置决定', 'Determined by Git transport configuration')
            }</dd>
          </dl>
          <div className="git-workbench-actions">
            <button type="button" disabled={disabled} onClick={() => execute({ kind: 'fetch', remote: remote.name })}>Fetch</button>
            <button type="button" disabled={disabled || !upstreamTarget || !status.head || !status.branch || trackedChanges}
              onClick={() => execute({ kind: 'pull', remote: remote.name, branch: upstreamTarget })}>{t('仅快进拉取', 'Fast-forward pull')}</button>
          </div>
          {!upstreamTarget && <p>{t('请选中当前分支配置的上游远端以拉取。', 'Select the configured upstream remote to pull.')}</p>}
          {upstreamTarget && trackedChanges && <p>{t('处理已跟踪文件的改动后可拉取。', 'Resolve tracked changes before pulling.')}</p>}
          <form className="git-workbench-inline-form" onSubmit={event => {
            event.preventDefault();
            if (!disabled && status.branch && status.head && pushBranch.trim()) {
              execute({ kind: 'push', remote: remote.name, branch: pushBranch });
            }
          }}>
            <label>{t('要推送到的远端分支', 'Destination branch for push')}
              <input spellCheck={false} value={pushBranch} disabled={disabled || !status.branch}
                onChange={event => setDestination(event.target.value)}/>
            </label>
            <button type="submit" disabled={disabled || !status.head || !status.branch || !pushBranch.trim()}>{t('推送', 'Push')}</button>
          </form>
        </div>}
    </section>}
  </>;
}

export function GitWorkbenchPanel({
  identityScope, identityRevision, onIdentityChanged, onManageIdentity,
  scope, overlay, busy, language, onClose, preferences, templateContext, guidance, history, github, layout = 'unified', onError, onStatus,
  expanded = false, width = 'standard', onWidthChange, onToggleExpanded,
}: {
  scope: GitWorkbenchScope; overlay: boolean; busy: boolean; language: Language; onClose: () => void;
  identityScope?: GitHubScope; identityRevision?: string; onIdentityChanged?(): void; onManageIdentity?(): void;
  preferences?: GitTemplateValues; templateContext?: GitTemplateContext; guidance?: string[];
  history?: (status: GitWorkbenchReadyStatus | undefined, refresh: number) => ReactNode;
  github?: (status: GitWorkbenchReadyStatus) => ReactNode; layout?: DiffLayout; onError?: (error: string) => void;
  onStatus?: (status: RepositoryWorkbenchStatus) => void;
  expanded?: boolean; width?: 'standard' | 'wide'; onWidthChange?: (value: RightPanelWidth) => void; onToggleExpanded?: () => void;
}) {
  const [pane, setPane] = useState<GitPane>('workspace');
  const [locationOpen, setLocationOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [once, setOnce] = useState<{ key: string; id: string }>();
  const [selecting, setSelecting] = useState(false);
  const locationId = useId();
  const [refresh, setRefresh] = useState(0);
  const identityKey = JSON.stringify([identityScope?.workspace, identityScope?.sessionId]);
  const accounts = useGitHubRead(identityScope ? () => window.desktop!.githubStatus(identityScope) : undefined,
    JSON.stringify([identityScope, identityRevision, refresh]));
  const identities = accounts.value;
  const nextId = once?.key === identityKey ? once.id : undefined;
  const active = identities?.connections.find(item => item.id === identities.selectedId);
  const next = nextId ? identities?.connections.find(item => item.id === nextId) : active;
  const author = next?.author ?? identities?.author;
  const identityUnavailable = !!identityScope && (accounts.loading || accounts.error !== undefined || !!identities?.storageUnavailable
    || !!(nextId ?? identities?.selectedId) && !next);
  const [state, setState] = useState<{ result?: RepositoryWorkbenchStatus; pending: boolean }>({ pending: true });
  const [details, setDetails] = useState<GitWorkbenchDetails | null>();
  const [inFlight, setInFlight] = useState(false);
  const [receipt, setReceipt] = useState<GitWorkbenchResult>();
  const [error, setError] = useState('');
  const [commitReview, setCommitReview] = useState<{
    approval: GitWorkbenchApproval & { commit: NonNullable<GitWorkbenchApproval['commit']> }; message: string;
  }>();
  const [draftMessage, setDraftMessage] = useState<string>();
  const mounted = useRef(false);
  const executing = useRef(false);
  const sessionBusy = useRef(busy);
  sessionBusy.current = busy;
  const statusCallback = useRef(onStatus);
  statusCallback.current = onStatus;
  const contentId = useId();
  const t: Translate = (zh, en) => language === 'zh' ? zh : en;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (busy) return;
    const desktop = window.desktop;
    if (!desktop) {
      setState({ result: { state: 'unavailable' }, pending: false });
      return;
    }
    let current = true;
    setState(snapshot => ({ ...snapshot, pending: true }));
    setDetails(undefined);
    void desktop.repositoryGitDetails(scope).then(value => {
      if (current) setDetails(value);
    }).catch(() => { if (current) setDetails(null); });
    void desktop.repositoryStatus(scope).then(result => {
      if (!current) return;
      setState({ result, pending: false });
      statusCallback.current?.(result);
    }).catch(() => {
      if (current) setState({ result: { state: 'failed' }, pending: false });
    });
    return () => { current = false; };
  }, [busy, refresh, scope]);

  const showError = (value: string) => {
    setError(value);
    onError?.(value);
  };
  const selectIdentity = async (target: GitHubScope, id: string) => {
    setSelecting(true);
    try {
      await window.desktop!.githubSelect({ scope: target, connectionId: id || null });
      setOnce(undefined);
      accounts.reload();
      onIdentityChanged?.();
    } catch (error) { showError(gitHubError(error, t)); }
    finally { setSelecting(false); }
  };
  const finishOperation = async (operation: GitWorkbenchOperation, preparedId?: string) => {
    const desktop = window.desktop;
    if (!desktop || executing.current || busy) return;
    executing.current = true;
    setInFlight(true);
    setReceipt(undefined);
    setError('');
    let refreshAfter = true;
    try {
      if (!preparedId && identityScope && (operation.kind === 'commit' || operation.kind === 'push')) {
        const connection = operation.kind === 'commit' ? next : active;
        if (identityUnavailable || selecting || (!connection && identities?.selectedId) || (nextId && operation.kind === 'commit' && !next?.author))
          throw new Error(t('请先核对 Git 身份。', 'Check the Git identity first.'));
        if (connection) operation = { ...operation, identity: { scope: identityScope, id: connection.id, revision: connection.revision,
          once: operation.kind === 'commit' && !!nextId, author: connection.author } };
      }
      const approval = preparedId === undefined ? await desktop.repositoryGitPrepare(scope, operation) : undefined;
      if (!mounted.current || sessionBusy.current) return;
      if (approval?.commit && approval.operation.kind === 'commit') {
        setCommitReview({ approval: { ...approval, commit: approval.commit }, message: approval.operation.message });
        refreshAfter = false;
        return;
      }
      if (operation.kind === 'commit' && !preparedId) throw new Error(t('提交预览不可用。', 'Commit preview is unavailable.'));
      const id = preparedId ?? approval?.id;
      if (!id) throw new Error(t('无法准备 Git 操作。', 'Could not prepare Git operation.'));
      const value = await desktop.repositoryGitApply(scope, id);
      if (!mounted.current) return;
      setReceipt(value);
      if (value.status === 'applied' && operation.kind === 'commit') { setDraftMessage(undefined); setOnce(undefined); }
    } catch (value) {
      if (mounted.current) setError(bridgeError(value, t('Git 操作失败。', 'Git operation failed.')));
    } finally {
      executing.current = false;
      if (mounted.current) {
        setInFlight(false);
        if (refreshAfter) setRefresh(revision => revision + 1);
      }
    }
  };
  const result = state.result?.state === 'ready' ? state.result : undefined;
  const templates = preferences && gitTemplateDefaults({ defaults: preferences, projects: {} }, undefined,
    { ...templateContext, branch: result ? result.branch : templateContext?.branch });
  const disabled = busy || inFlight || state.pending || selecting;
  const message = busy ? t('会话忙碌，结束后更新状态。', 'Waiting for this session before refreshing.')
    : state.pending ? t('正在读取仓库状态…', 'Reading repository status…')
    : state.result?.state === 'not-git' ? t('当前目录不属于 Git 仓库。', 'This directory is not in a Git repository.')
    : state.result?.state === 'unavailable' ? t('此电脑上的 Git 不可用。', 'Git is unavailable on this computer.')
    : !result ? t('无法读取仓库状态。请刷新重试。', 'Could not read repository status. Try refreshing.') : undefined;
  const sections: Array<{ id: GitPane; label: string }> = [
    { id: 'workspace', label: t('工作区', 'Workspace') },
    { id: 'branches', label: t('分支与同步', 'Branches & sync') },
    ...(history ? [{ id: 'history' as const, label: t('历史', 'History') }] : []),
  ];
  return <div className={`review-track is-open${overlay ? ' is-overlay' : ''}${width === 'wide' ? ' is-wide' : ''}`}>
    <aside className={`review-panel right-inspector-surface git-workbench-panel${expanded ? ' is-expanded' : ''}`} id="git-panel"
      aria-label={t('Git 工作台', 'Git workbench')}>
      <header className="review-header right-panel-header">
        <h2>{t('Git 工作台', 'Git workbench')}</h2>
        {onWidthChange && <RightPanelWidthControl value={expanded ? 'fullscreen' : width} language={language} panel="git" onChange={onWidthChange}/>}
        {onToggleExpanded && <RightPanelExpandButton expanded={expanded} language={language} onToggle={onToggleExpanded}/>}
        <button type="button" className={`icon-button${state.pending && !busy ? ' is-refreshing' : ''}`} disabled={disabled}
          aria-label={t('刷新 Git 状态', 'Refresh Git status')} onClick={() => {
            setReceipt(undefined);
            setError('');
            setRefresh(value => value + 1);
          }}><RefreshCw size={15}/></button>
        <button type="button" className="icon-button" aria-label={t('关闭 Git', 'Close Git')} onClick={onClose}><X size={16}/></button>
      </header>
      {(result || details || state.result?.state === 'failed') && <nav className="git-workbench-tabs" aria-label={t('Git 页面', 'Git views')}>{sections.map(section =>
        <button type="button" key={section.id} className="text-tab" aria-current={pane === section.id ? 'page' : undefined}
          aria-controls={contentId} onClick={() => setPane(section.id)}>{section.label}</button>
      )}</nav>}
      <div className="review-scroll git-workbench-body" id={contentId} aria-busy={inFlight || (state.pending && !busy)}>
        {message && <p className="git-workbench-notice" role="status">{message}</p>}
        {inFlight && <p className="git-workbench-notice" role="status">{t('正在处理 Git 操作…', 'Git operation in progress…')}</p>}
        {error && <p className="git-workbench-notice is-error" role="alert">{error}</p>}
        {receipt && <p className="git-workbench-notice" role="status">{receipt.status === 'cancelled'
          ? t('已取消 Git 操作。', 'Git operation cancelled.')
          : receipt.commit ? <>{t('已提交', 'Committed')} <code>{receipt.commit.slice(0, 12)}</code></> : t('Git 操作已完成。', 'Git operation completed.')}</p>}
        {result && <>
          <button type="button" className="git-workbench-location" aria-expanded={locationOpen}
            aria-controls={locationId} onClick={() => setLocationOpen(value => !value)}>
            <GitBranch size={17} aria-hidden="true"/>
              <strong><bdi>{result.branch ? visibleValue(result.branch) : t('游离 HEAD', 'Detached HEAD')}</bdi></strong>
              <small>{result.grouped ? t(`${result.changedCount} 项改动`, `${result.changedCount} changes`)
                : t(`${result.changedCount} 个文件有改动`, `${result.changedCount} ${result.changedCount === 1 ? 'file' : 'files'} changed`)}</small>
              <DisclosureChevron/>
          </button>
          <dl id={locationId} hidden={!locationOpen} className="git-workbench-facts git-workbench-location-facts">
            <dt>{result.linkedWorktree ? t('关联工作树', 'Linked worktree') : t('工作树', 'Worktree')}</dt>
            <dd><bdi>{visibleValue(result.worktreeName)}</bdi></dd>
            <dt>HEAD</dt><dd>{result.head ? <code>{result.head}</code> : t('尚无提交', 'No commits yet')}</dd>
            {details && <>
              <dt>{t('仓库', 'Repository')}</dt><dd><bdi>{visibleValue(details.commonDir)}</bdi></dd>
              <dt>{t('当前工作树', 'Current worktree')}</dt><dd><bdi>{visibleValue(details.root)}</bdi></dd>
            </>}
            <dt>{t('本地记录的上游', 'Locally known upstream')}</dt><dd>{result.upstream ? <bdi>{visibleValue(result.upstream)}</bdi> : t('未配置', 'Unconfigured')}
              {result.ahead !== null && result.behind !== null && <small className="git-workbench-tracking">{t(
                `领先 ${result.ahead} · 落后 ${result.behind}`, `Ahead ${result.ahead} · behind ${result.behind}`)}</small>}
            </dd>
          </dl>
          {identityScope && <div className="git-identity">
            <button type="button" className="git-workbench-location" aria-expanded={identityOpen} onClick={() => setIdentityOpen(!identityOpen)}>
              <UserRound size={16}/><strong>{next ? `@${next.login}` : identityUnavailable ? t('核对 Git 身份', 'Check Git identity') : t('本机 Git', 'Local Git')}</strong>
              <small>{nextId ? t('仅下次提交', 'Next commit') : identities?.sessionConnectionId ? t('当前会话', 'Conversation') : t('当前项目', 'Project')}</small><DisclosureChevron/>
            </button>
            {identityOpen && <div className="git-workbench-form">
              {accounts.error !== undefined && <p role="alert">{gitHubError(accounts.error, t)}</p>}
              {identities && <>
                {(['once', 'session', 'project'] as const).map(mode => {
                  if (mode === 'session' && !identityScope.sessionId) return null;
                  const id = mode === 'once' ? nextId : mode === 'session' ? identities.sessionConnectionId : identities.projectConnectionId;
                  return <label key={mode}>{mode === 'once' ? t('仅下次提交署名', 'Next commit author') : mode === 'session' ? t('会话账户', 'Conversation account') : t('项目默认账户', 'Project default account')}
                    <DisclosureSelect value={id ?? ''} disabled={disabled || identities.storageUnavailable} onChange={event => {
                      const value = event.currentTarget.value;
                      if (mode === 'once') setOnce(value ? { key: identityKey, id: value } : undefined);
                      else void selectIdentity(mode === 'project' ? { workspace: identityScope.workspace } : identityScope, value);
                    }}>
                      <option value="">{mode === 'once' ? t('沿用当前身份', 'Use current identity') : mode === 'session' ? t('使用项目默认账户', 'Use project default') : t('沿用全局设置', 'Use global settings')}</option>
                      {id && !identities.connections.some(item => item.id === id) && <option disabled value={id}>{t('账户已断开', 'Disconnected account')}</option>}
                      {identities.connections.map(item => <option key={item.id} value={item.id} disabled={mode === 'once' && !item.author}>
                        {item.label} @{item.login}{mode === 'once' && !item.author ? t('（未设署名）', ' (no author)') : ''}
                      </option>)}
                    </DisclosureSelect>
                  </label>;
                })}
                <dl className="git-workbench-facts">
                  <dt>GitHub API</dt><dd>{active ? `@${active.login}` : t('未连接', 'Not connected')}</dd>
                  <dt>{t('提交署名', 'Author')}</dt><dd>{[author?.name, author?.email].filter(Boolean).join(' · ') || t('未配置', 'Unconfigured')}</dd>
                  <dt>{t('推送身份', 'Push identity')}</dt><dd>{t('由本机 Git 决定，账户未核实', 'Local Git, account unverified')}</dd>
                </dl>
                {next && (!next.author || next.id !== active?.id) && <p className="git-workbench-notice">{t('提交署名与 API 账户可能不同。', 'Commit author and API account may differ.')}</p>}
              </>}
              <button type="button" disabled={disabled} onClick={onManageIdentity}>{t('管理 GitHub 身份', 'Manage GitHub identities')}</button>
            </div>}
          </div>}
          {pane === 'workspace' && <>
            <GitWorkingFiles status={result} scope={scope} language={language} disabled={disabled} revision={refresh} layout={layout}
              execute={operation => { void finishOperation(operation); }} onError={showError}/>
            {result.totals.conflicts > 0 && <p className="git-workbench-notice">{t('解决并暂存冲突后即可预览提交。', 'Resolve and stage conflicts before previewing the commit.')}</p>}
            {guidance && guidance.length > 0 && <GitGuidance paths={guidance} language={language}/>}
            <GitCommitForm message={draftMessage ?? templates?.commitMessage ?? ''} onMessage={setDraftMessage} language={language}
              disabled={disabled || identityUnavailable} canPreview={result.totals.staged > 0 && result.totals.conflicts === 0}
              execute={operation => { void finishOperation(operation); }}/>
          </>}
        </>}
          {pane === 'branches' && <>
            {guidance && guidance.length > 0 && <GitGuidance paths={guidance} language={language}/>}
            {details ? <GitBranches key={details.root} status={result} details={details}
              branchName={templates?.branchName} disabled={disabled || !result} language={language} execute={operation => { void finishOperation(operation); }}/>
              : <p className="git-workbench-notice" role="status">{details === undefined
                ? t('正在读取分支与远端…', 'Reading branches and remotes…')
                : t('无法读取分支与远端。请刷新重试。', 'Could not read branches and remotes. Try refreshing.')}</p>}
            {!busy && result && github?.(result)}
          </>}
          {pane === 'history' && !busy && history?.(result, refresh)}
      </div>
      {commitReview && <GitCommitReview {...commitReview} scope={scope} language={language} layout={layout} disabled={disabled}
        onClose={() => setCommitReview(undefined)} onError={showError} onApply={() => {
          setCommitReview(undefined);
          void finishOperation({ kind: 'commit', message: commitReview.message }, commitReview.approval.id);
        }}/>}
    </aside>
  </div>;
}
