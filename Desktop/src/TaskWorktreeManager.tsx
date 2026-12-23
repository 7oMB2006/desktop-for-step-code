import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { CircleCheck, FileDiff, FolderOpen, GitBranch, GitFork, MessageSquare, RotateCw, TriangleAlert } from 'lucide-react';
import { WorkbenchHeading } from './WorkbenchHeading';
import { IconButton } from './IconButton';
import type { ProjectTaskWorktree } from './contracts';
import { ScrollThumb } from './ConversationScrollThumb';
import './task-worktree-manager.css';

interface TaskWorktreeManagerProps {
  projectName: string;
  language: 'zh' | 'en';
  project: string;
  onClose: () => void;
  onOpen: (id: string, path: string, current: () => boolean) => Promise<void>;
}

interface RowProps {
  item: ProjectTaskWorktree;
  language: 'zh' | 'en';
  openingSession?: string;
  onOpenSession: (id: string) => void;
  onOpenFolder: (id: string) => void;
}

function TaskWorktreeRow({ item, language, openingSession, onOpenSession, onOpenFolder }:
  RowProps) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const { git } = item;
  const title = item.title?.trim();
  const name = title || item.branch;
  const branch = <span className="task-worktree-manager-branch">
    <GitBranch size={13} aria-hidden="true"/><code dir="ltr">{item.branch}</code>
  </span>;
  const activity = {
    running: t('运行中', 'Running'),
    waiting: t('等待处理', 'Waiting'),
    idle: t('空闲', 'Idle'),
    'not-open': t('未打开', 'Not open'),
    unknown: t('会话状态未知', 'Activity unknown'),
  }[item.activity];
  const history = item.session === 'missing' ? t('找不到会话记录', 'Conversation missing')
    : item.session === 'unknown' ? t('无法确认会话记录', 'Conversation unverified') : undefined;
  const openSession = t('打开会话', 'Open conversation');
  const openFolder = t('打开工作树目录', 'Open worktree folder');
  const canOpenSession = item.session === 'available';
  const GitIcon = git.state !== 'ready' ? TriangleAlert : git.dirty ? FileDiff : CircleCheck;
  const gitLabel = git.state !== 'ready' ? t('Git 状态不可用', 'Git status unavailable')
    : git.dirty ? t('有未提交改动', 'Uncommitted changes') : t('无未提交改动', 'No uncommitted changes');
  const uniqueCommits = git.state === 'ready' ? git.uniqueCommits.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US') : undefined;
  return <li className="task-worktree-manager-row" data-session-id={item.sessionId}>
    <div className="task-worktree-manager-identity">
      <div className="task-worktree-manager-row-heading">
        {title ? <strong dir="auto">{title}</strong> : branch}
        <span className="task-worktree-manager-activity" data-state={item.activity}>
          <i aria-hidden="true"/>{activity}
        </span>
      </div>
      {title && branch}
      <code className="task-worktree-manager-path" dir="ltr">{item.path}</code>
      {history && <span className="task-worktree-manager-history">{history}</span>}
    </div>
    <div className="task-worktree-manager-git" data-state={git.state === 'ready' ? (git.dirty ? 'dirty' : 'clean') : 'unavailable'}>
      <span><GitIcon size={14} aria-hidden="true"/>{gitLabel}</span>
      {git.state === 'ready' && <span className="task-worktree-manager-commits">
        {t(`${uniqueCommits} 个提交不在项目 HEAD`, `${uniqueCommits} ${git.uniqueCommits === 1 ? 'commit' : 'commits'} not in project HEAD`)}
      </span>}
    </div>
    <div className="task-worktree-manager-actions">
      <button type="button" className="icon-button task-worktree-manager-open-session"
        aria-label={`${openSession}: ${name}`} data-tooltip={openSession} disabled={!canOpenSession}
        aria-disabled={Boolean(openingSession) || undefined} aria-busy={openingSession === item.sessionId || undefined}
        onClick={() => onOpenSession(item.sessionId)}><MessageSquare size={16} aria-hidden="true"/></button>
      <button type="button" className="icon-button task-worktree-manager-open-folder"
        aria-label={`${openFolder}: ${name}`} data-tooltip={openFolder}
        onClick={() => onOpenFolder(item.sessionId)}><FolderOpen size={16} aria-hidden="true"/></button>
    </div>
  </li>;
}

export function TaskWorktreeManager({ project, projectName, language, onOpen, onClose }: TaskWorktreeManagerProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [items, setItems] = useState<ProjectTaskWorktree[]>();
  const [refreshing, setRefreshing] = useState(true);
  const [openingSession, setOpeningSession] = useState<string>();
  const [failure, setFailure] = useState<'read' | 'session' | 'folder'>();
  const refresh = useCallback(async () => {
    setRefreshing(true);
    setFailure(undefined);
    try { setItems(await window.desktop!.projectTaskWorktrees(project)); }
    catch { setFailure('read'); }
    finally { setRefreshing(false); }
  }, [project]);
  useLayoutEffect(() => {
    heading.current?.focus();
    void refresh();
  }, [refresh]);
  const onOpenSession = async (id: string) => {
    const item = items?.find(entry => entry.sessionId === id);
    if (openingSession || item?.session !== 'available') return;
    setOpeningSession(id);
    setFailure(undefined);
    try { await onOpen(id, item.path, () => Boolean(heading.current)); }
    catch { setFailure('session'); }
    finally { setOpeningSession(undefined); }
  };
  const onOpenFolder = async (id: string) => {
    setFailure(undefined);
    try { await window.desktop!.openProjectTaskWorktreeFolder(project, id); }
    catch { setFailure('folder'); }
  };
  const scroll = useRef<HTMLDivElement>(null);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const error = failure === 'read' ? t('无法读取工作树，请刷新重试。', 'Could not read worktrees. Refresh and try again.')
    : failure === 'session' ? t('未能打开此会话，请刷新重试。', 'Could not open this conversation. Refresh and try again.')
    : failure === 'folder' ? t('无法打开工作树目录，目录可能已移动。', 'Could not open the worktree folder. It may have moved.') : undefined;
  const count = items?.length.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
  return <section className="task-worktree-manager workbench-surface" aria-label={t('工作树', 'Worktrees')}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) return;
      event.preventDefault(); event.stopPropagation(); onClose();
    }}>
    <WorkbenchHeading headingRef={heading} icon={GitFork} title={t('工作树', 'Worktrees')}
      onBack={onClose} backLabel={t('返回会话', 'Back to conversation')}>
      <div className="workbench-actions">
        <IconButton className="icon-button task-worktree-manager-refresh" title={t('刷新工作树', 'Refresh worktrees')}
          aria-disabled={refreshing || undefined} onClick={() => { if (!refreshing) void refresh(); }}><RotateCw size={15}/></IconButton>
      </div>
    </WorkbenchHeading>
    <div className="workbench-scroll-frame">
      <div ref={scroll} id="task-worktree-manager-scroll" className="workbench-scroll">
        <div className="workbench-column task-worktree-manager-content">
          <div className="task-worktree-manager-meta">
            <h2 id="task-worktree-manager-scope"><bdi>{projectName}</bdi> · {t('DFSC 任务工作树', 'DFSC task worktrees')}</h2>
            <div role="status">
              {refreshing && <span>{items ? t('正在刷新…', 'Refreshing...') : t('正在读取…', 'Loading...')}</span>}
              {openingSession && <span>{t('正在打开会话…', 'Opening conversation...')}</span>}
              {count !== undefined && <span>{t(`共 ${count} 个`, `${count} total`)}</span>}
            </div>
          </div>
          {error && <div className="task-worktree-manager-error" role="alert">
            <TriangleAlert size={15} aria-hidden="true"/><span>{error}</span>
          </div>}
          {items?.length === 0 ? <div className="task-worktree-manager-empty">
            <GitBranch size={22} aria-hidden="true"/>
            <p>{t('此项目还没有 DFSC 任务工作树', 'No DFSC task worktrees in this project')}</p>
          </div> : !!items?.length && <ul className="workbench-list" aria-labelledby="task-worktree-manager-scope">
            {items.map(item => <TaskWorktreeRow key={item.sessionId} item={item} language={language}
              openingSession={openingSession} onOpenSession={onOpenSession} onOpenFolder={onOpenFolder}/>)}
          </ul>}
        </div>
      </div>
      <ScrollThumb scrollRef={scroll} language={language} messageCount={items?.length ?? 0}
        label={t('工作树列表滚动', 'Worktree list scroll')} scrollId="task-worktree-manager-scroll"
        contentSelector=".task-worktree-manager-content" className="workbench-scroll-thumb"/>
    </div>
  </section>;
}
