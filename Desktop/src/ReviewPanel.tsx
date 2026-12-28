import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Columns2, FileCode2, GitBranch, RefreshCw, Rows2, X } from 'lucide-react';
import type { DiffLayout } from './panel-preferences';
import type { Message, RepositoryDiff, RepositoryFile, RepositoryFileDiff } from './contracts';
import { createTurnChangesReader, type TurnFile } from './turn-changes';
import { lastCompletedResponse, redactDiffText, sensitiveDiffPath } from './review-source';
import { FilePreview } from './TurnChanges';
import { DiffCount } from './DiffCount';
import { DisclosureChevron } from './DisclosureChevron';
import { AppMenu } from './AppMenu';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { RightPanelWidthControl, type RightPanelWidth } from './RightPanelWidthControl';
import { turnTime } from './ConversationNavigation';
import './review-panel.css';
import { usePanelServices } from './CodingPanelServices';

type Source = 'turn' | 'branch';
type ReviewFile = { file: TurnFile; repository?: RepositoryFile };
interface RemoteReviewSource {
  platform: 'darwin' | 'linux';
  diff(base?: string): Promise<RepositoryDiff>;
  fileDiff(base: string, path: string): Promise<RepositoryFileDiff>;
}
function DiffFile({ file, repository, source, runtimeId, base, revision, language, onError, layout, remote }: ReviewFile & {
  source: Source; runtimeId?: string; base?: string; revision: string; language: 'zh' | 'en'; onError: (error: string) => void;
  layout: DiffLayout; remote?: RemoteReviewSource;
}) {
  const [open, setOpen] = useState(false);
  const service = usePanelServices();
  const [present, setPresent] = useState(false);
  const [patch, setPatch] = useState<RepositoryFileDiff>();
  const [failed, setFailed] = useState(false);
  const id = useId();
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  useEffect(() => {
    if (!open || source !== 'branch' || !runtimeId || !base || (!remote && !service)) return;
    let live = true;
    setFailed(false);
    setPatch(undefined);
    void (remote ? remote.fileDiff(base, file.path) : service!.repositoryFileDiff(runtimeId, base, file.path))
      .then(value => { if (live) setPatch(value); })
      .catch(() => { if (live) { setPatch(undefined); setFailed(true); } });
    return () => { live = false; };
  }, [open, source, runtimeId, base, file.path, revision, service, remote]);
  const zh = language === 'zh';
  const normalized = remote ? file.path : file.path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const sensitive = sensitiveDiffPath(file.path) || file.edits.some(edit =>
    edit.rows.some(row => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(row.text)));
  const preview = sensitive ? undefined : source === 'turn' ? {
    ...file, edits: file.edits.map(edit => ({ ...edit, rows: edit.rows.map(row => ({ ...row, text: redactDiffText(row.text) })) })),
  } : patch?.rows.length ? {
    path: file.path, added: patch.added, removed: patch.removed,
    edits: [{ id: file.path, added: patch.added, removed: patch.removed, rows: patch.rows }],
  } : undefined;
  const reason = sensitive || patch?.reason === 'sensitive' ? (zh ? '敏感文件，内容不展示' : 'Sensitive file. Content is hidden.')
    : failed ? (zh ? '读取失败，请刷新后重试' : 'Could not read this change. Refresh to retry.')
    : patch?.reason === 'binary' ? (zh ? '二进制文件' : 'Binary file')
    : patch?.reason === 'too-large' ? (zh ? '文件超过预览上限' : 'File exceeds preview limits')
    : patch?.reason === 'unsupported' ? (zh ? '无法预览此文件类型或路径' : 'File type or path cannot be previewed')
    : patch?.reason ? (zh ? '无可预览的文本变化' : 'No text changes to preview')
    : (zh ? '读取中' : 'Loading');
  return <div className={`review-file${open ? ' is-open' : ''}`}>
    <button type="button" className="review-file-row" aria-expanded={open} aria-controls={id}
      aria-label={`${zh ? '预览变更' : 'Preview changes'} ${file.path}`} onClick={() => setOpen(value => !value)}>
      {repository ? <span className={`review-status status-${repository.status === '?' ? 'new' : repository.status}`}
        title={{ M: zh ? '修改' : 'Modified', A: zh ? '新增' : 'Added', D: zh ? '删除' : 'Deleted', '?': zh ? '未跟踪' : 'Untracked' }[repository.status]}>
        {repository.status}</span> : <FileCode2 size={15}/>}
      <span className="review-file-name"><b title={normalized.slice(slash + 1)}>{normalized.slice(slash + 1)}</b><small title={file.path}>
        {slash >= 0 ? normalized.slice(0, slash) : './'}
        {source === 'turn' && file.edits.length > 1 ? ` · ${file.edits.length} ${zh ? '次编辑' : 'edits'}` : ''}
      </small></span>
      <span className="review-file-counts">{repository?.binary ? <small>{zh ? '二进制' : 'Binary'}</small>
        : repository?.unavailable ? <small>--</small>
        : <><DiffCount value={file.added} kind="added"/><DiffCount value={file.removed} kind="removed"/></>}</span>
    </button>
    <div id={id} className={`review-file-body${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="review-file-inner">{present && (preview
        ? <FilePreview file={preview} language={language} onError={onError} layout={layout}/>
        : <p className="review-preview-state" role={failed ? 'alert' : undefined}>{reason}</p>)}</div>
    </div>
  </div>;
}

function ReviewContent({ runtimeId, messages, busy, active, language, expanded, onToggleExpanded, onClose, onError, repositoryRequest, onRepositoryRequestHandled, layout = 'unified', onLayoutChange, width = 'standard', onWidthChange, remote }: {
  runtimeId?: string; messages: Message[]; busy: boolean; active: boolean; language: 'zh' | 'en';
  onClose: () => void; onError: (error: string) => void;
  expanded: boolean; onToggleExpanded: () => void;
  width?: 'standard' | 'wide'; onWidthChange?: (value: RightPanelWidth) => void;
  repositoryRequest?: number;
  onRepositoryRequestHandled?: (request: number) => void;
  layout?: DiffLayout; onLayoutChange?: (layout: DiffLayout) => void;
  remote?: RemoteReviewSource;
}) {
  const service = usePanelServices();
  const [source, setSource] = useState<Source>(repositoryRequest || remote ? 'branch' : 'turn');
  useEffect(() => {
    if (!active || repositoryRequest === undefined) return;
    setSource('branch');
    onRepositoryRequestHandled?.(repositoryRequest);
  }, [active, repositoryRequest, onRepositoryRequestHandled]);
  const [base, setBase] = useState('');
  const [repository, setRepository] = useState<RepositoryDiff>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const baseTrigger = useRef<HTMLButtonElement>(null);
  const sourceMenuId = useId();
  const baseMenuId = useId();
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [baseOptions, setBaseOptions] = useState<string[]>();
  const baseRequest = useRef<symbol | undefined>(undefined);
  const closeSourceMenu = useCallback(() => setSourceMenuOpen(false), []);
  const closeBaseMenu = useCallback(() => {
    baseRequest.current = undefined;
    setBaseOptions(undefined);
  }, []);
  const showBase = source === 'branch' && repository?.state === 'ready';
  useLayoutEffect(() => {
    if (!active) closeSourceMenu();
    if (!active || !showBase) closeBaseMenu();
    return () => { baseRequest.current = undefined; };
  }, [active, showBase, closeSourceMenu, closeBaseMenu]);
  const platform = remote?.platform ?? window.desktop?.platform ?? 'win32';
  const read = useMemo(() => createTurnChangesReader(platform), [platform]);
  const last = useMemo(() => lastCompletedResponse(messages, busy), [messages, busy]);
  const changes = read(last?.items ?? []);
  const toolResults = messages.filter(message => message.role === 'toolResult').length;
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  useEffect(() => {
    if (!active || !runtimeId || (!remote && !service)) return;
    let live = true;
    setLoading(true); setFailed(false);
    void (remote ? remote.diff(base || undefined) : service!.repositoryDiff(runtimeId, base || undefined)).then(value => {
      if (!live) return;
      setRepository(value);
    }).catch(() => { if (live) { setRepository(undefined); setFailed(true); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [active, runtimeId, base, revision, busy, toolResults, service, remote]);
  const files: ReviewFile[] = source === 'turn' ? changes.files.map(file => ({ file })) : (repository?.files ?? []).map(repo => ({
    repository: repo, file: { path: repo.path, added: repo.added, removed: repo.removed, edits: [] },
  }));
  const added = source === 'turn' ? changes.added : repository?.added ?? 0;
  const removed = source === 'turn' ? changes.removed : repository?.removed ?? 0;
  const partial = source === 'turn' ? changes.incomplete : repository?.truncated || repository?.files.some(file => file.unavailable);
  const time = last?.timestamp ? turnTime(last.timestamp, language) : '';
  const selectedBase = base || repository?.base;
  const openBaseMenu = async () => {
    if (baseOptions || baseRequest.current) { closeBaseMenu(); return; }
    if ((!remote && !service) || !runtimeId || !selectedBase) return;
    const request = Symbol();
    baseRequest.current = request;
    try {
      // Refresh ref names on every opening, including branches added outside Desktop.
      const result = await (remote ? remote.diff(selectedBase) : service!.repositoryDiff(runtimeId, selectedBase));
      if (baseRequest.current !== request) return;
      if (result.state !== 'ready' || !result.bases.includes(selectedBase)) throw new Error('Comparison base unavailable');
      closeSourceMenu();
      setBaseOptions(result.bases);
    } catch {
      if (baseRequest.current === request) onError(t('无法打开变更菜单', 'Could not open the changes menu'));
    } finally {
      if (baseRequest.current === request) baseRequest.current = undefined;
    }
  };
  const sourceLabel = t('变更来源', 'Change source');
  const baseLabel = t('对比基线', 'Comparison base');
  const sources = [{ id: 'turn', label: t('上一轮', 'Last turn') }, { id: 'branch', label: t('分支', 'Branch') }];
  const empty = source === 'turn' ? t('上一轮没有已记录的文件变更', 'No recorded file changes in the last turn')
    : loading ? t('读取中', 'Loading')
    : failed ? t('仓库读取失败，请刷新重试', 'Could not read the repository. Refresh to retry.')
    : !runtimeId ? t('请先打开一个会话', 'Open a session first.')
    : repository?.state === 'not-git' ? t('当前目录不是 Git 仓库，无法查看分支差异。', 'This directory is not a Git repository. Branch differences are unavailable.')
    : repository?.state === 'unborn' ? t('仓库尚无提交，暂时没有可对比的分支基线。', 'This repository has no commits yet. No branch baseline is available.')
    : repository?.state === 'unavailable' ? t('Git 不可用，无法读取分支差异。', 'Git is unavailable. Branch differences cannot be read.')
    : t('与基线一致', 'No changes from the base');
  const LayoutIcon = layout === 'unified' ? Rows2 : Columns2;
  return <>
    <header className="review-header right-panel-header"><h2>{t('变更', 'Changes')}</h2>
      {onWidthChange && <RightPanelWidthControl value={expanded ? 'fullscreen' : width} language={language} panel="review" onChange={onWidthChange}/>}
      {onLayoutChange && <button type="button" className="icon-button" data-diff-layout={layout}
        aria-label={layout === 'unified' ? t('切换为左右对比', 'Switch to side-by-side diff') : t('切换为行内对比', 'Switch to inline diff')}
        data-tooltip={layout === 'unified' ? t('切换为左右对比', 'Switch to side-by-side diff') : t('切换为行内对比', 'Switch to inline diff')}
        onClick={() => onLayoutChange(layout === 'unified' ? 'split' : 'unified')}>
        <span className="review-layout-icon" aria-hidden="true">
          <LayoutIcon size={15} className="review-layout-before"/>
          <LayoutIcon size={15} className="review-layout-after"/>
        </span>
      </button>}
      <RightPanelExpandButton expanded={expanded} language={language} onToggle={onToggleExpanded}/>
      <button type="button" className={`icon-button${loading ? ' is-refreshing' : ''}`} disabled={loading || !runtimeId}
        aria-label={t('刷新变更', 'Refresh changes')} data-tooltip={t('刷新变更', 'Refresh changes')}
        onClick={() => setRevision(value => value + 1)}><RefreshCw size={15}/></button>
      <button type="button" className="icon-button" aria-label={t('关闭变更', 'Close changes')} onClick={onClose}><X size={16}/></button>
    </header>
    <div className="review-toolbar">
      <button ref={sourceTrigger} type="button" className="review-select" aria-label={sourceLabel} aria-haspopup="menu"
        aria-expanded={active && sourceMenuOpen} aria-controls={sourceMenuId}
        onClick={() => { closeBaseMenu(); setSourceMenuOpen(open => !open); }}>
        {source === 'turn' ? sources[0].label : sources[1].label}
        <DisclosureChevron/>
      </button>
      <AppMenu id={sourceMenuId} anchor={sourceTrigger} open={active && sourceMenuOpen} label={sourceLabel}
        items={sources} selected={source} onClose={closeSourceMenu}
        onSelect={id => { if (id === 'turn' || id === 'branch') setSource(id); }}/>
      {(source === 'turn' || repository?.state === 'ready') &&
        <span className="review-totals"><DiffCount value={added} kind="added"/><DiffCount value={removed} kind="removed"/></span>}
    </div>
    {showBase ? <div className="review-base">
      <GitBranch size={14}/><span className="review-current-branch" title={repository?.branch}>{repository?.branch}</span><span>←</span>
      <button ref={baseTrigger} type="button" className="review-select" aria-label={baseLabel} aria-haspopup="menu"
        aria-expanded={active && Boolean(baseOptions)} aria-controls={baseMenuId} title={selectedBase}
        onClick={() => void openBaseMenu()}
        onBlur={() => { baseRequest.current = undefined; }}
        onKeyDown={event => {
          if (event.key === 'Escape' && baseRequest.current) { event.stopPropagation(); closeBaseMenu(); }
        }}>
        <span>{selectedBase}</span>
        <DisclosureChevron/>
      </button>
      <AppMenu id={baseMenuId} anchor={baseTrigger} open={active && Boolean(baseOptions)} label={baseLabel}
        items={(baseOptions ?? []).map(id => ({ id, label: id }))} selected={selectedBase} onClose={closeBaseMenu}
        maxVisibleItems={8} onSelect={id => {
          if (!baseOptions?.includes(id)) return;
          setBase(id);
          setRevision(value => value + 1);
        }}/>
    </div> : null}
    <div className="review-scope">
      <span>{source === 'turn' ? `${t('工具记录', 'Tool records')}${last ? ` · ${t(`第 ${last.number} 轮`, `Turn ${last.number}`)}` : ''}`
        : repository?.state === 'ready' ? t('仓库净变化 · 含工作区', 'Repository net changes · includes worktree')
          : t('分支比较', 'Branch comparison')}</span>
      <span>{partial ? t('部分记录', 'Partial') : source === 'turn' ? time
        : repository?.state === 'ready' ? `${files.length} ${t('个文件', 'files')}` : ''}</span>
    </div>
    {failed && <div className="review-error" role="alert">{t('仓库读取失败，可重试刷新', 'Repository refresh failed. Retry refreshing.')}</div>}
    <div className="review-scroll" aria-busy={source === 'branch' && loading}>
      {files.map(item => <DiffFile key={`${source}:${source === 'branch' ? base || repository?.base : ''}:${item.file.path}`} {...item} source={source}
        base={base || repository?.base} runtimeId={runtimeId} revision={`${revision}:${toolResults}:${busy}`}
        language={language} onError={onError} layout={layout} remote={remote}/>)}
      {!files.length && <div className="review-empty"><FileCode2 size={22}/>
        <p>{empty}</p>
      </div>}
    </div>
    <footer className="review-footer"><span>{source === 'turn' ? t('按次累计', 'Per-edit totals') : t('只读比较', 'Read-only comparison')}</span>
      <span>{source === 'turn' ? `${files.length} ${t('个文件', 'files')}` : repository?.revision?.slice(0, 8)}</span></footer>
  </>;
}

export function ReviewPanel({ open, replaced, overlay, ...props }: {
  open: boolean; replaced: boolean; overlay: boolean; runtimeId?: string; messages: Message[]; busy: boolean;
  language: 'zh' | 'en'; onClose: () => void; onError: (error: string) => void;
  expanded: boolean; onToggleExpanded: () => void;
  width?: 'standard' | 'wide'; onWidthChange?: (value: RightPanelWidth) => void;
  repositoryRequest?: number;
  onRepositoryRequestHandled?: (request: number) => void;
  layout?: DiffLayout; onLayoutChange?: (layout: DiffLayout) => void;
  remote?: RemoteReviewSource;
}) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useLayoutEffect(() => {
    if (!open && matchMedia('(prefers-reduced-motion: reduce)').matches) setPresent(false);
  }, [open]);
  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  if (!present) return null;
  return <div className={`review-track${open ? ' is-open' : ''}${overlay ? ' is-overlay' : ''}${replaced ? ' is-replaced' : ''}${props.width === 'wide' ? ' is-wide' : ''}`}>
    <aside className={`review-panel right-inspector-surface${props.expanded ? ' is-expanded' : ''}${open ? '' : ' is-closing'}`} id={props.remote ? 'ssh-review-panel' : 'review-panel'}
      aria-label={props.language === 'zh' ? '变更' : 'Changes'} aria-hidden={!open} inert={!open}>
      <ReviewContent key={props.runtimeId ?? 'empty'} {...props} active={open}/>
    </aside>
  </div>;
}
