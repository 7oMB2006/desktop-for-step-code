import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent } from 'react';
import { Folder, FolderOpen, MessageSquare, MoreHorizontal, Plus, Tag } from 'lucide-react';
import type { Preferences, Session } from './contracts';
import { filterSessions } from './session-search';
import { initialRows, pageSize, sessionPage } from './session-page';
import { orderSessions } from './sidebar-order';
import { normalizedWorkspaceKey } from './workspace-key';
import { SessionSearchText } from './SessionSearchText';
import { SessionTitleText } from './SessionTitleText';
import { useSidebarMotion } from './use-sidebar-motion';
import { activityLabel, type SidebarActivity } from './sidebar-state';
import { allSessionLabels, EMPTY_SESSION_LABELS, sessionLabelIds, visibleSessionLabel, type SessionLabel, type SshLabelTarget } from './session-labels';

export type SidebarPreferences = Pick<Preferences, 'language' | 'workspace' | 'workspaces' | 'workspaceNames'
  | 'archivedSessionIds' | 'sessionSort' | 'sessionOrder' | 'pinnedWorkspaces' | 'collapsedWorkspaces' | 'sessionLabels'>;
export type SidebarContextMenu = { id: string; x: number; y: number; trigger?: HTMLElement } & (
  { type: 'session' | 'workspace' } | { type: 'ssh-session'; target: SshLabelTarget; rename: () => void }
);
type Actions = {
  navigate: (id: string) => void;
  context: (menu: SidebarContextMenu) => void;
  toggle: (key: string) => void;
  moveSession: (id: string, target: string, after: boolean) => void;
  moveWorkspace: (id: string, target: string, after: boolean) => void;
  create: (path: string) => void;
  createIndependent: () => void;
  openProject: (trigger?: HTMLButtonElement) => void;
};
type Caller = { name: string; live: boolean; mark: React.ReactNode };
type Props = {
  callers?: ReadonlyMap<string, Caller>;
  workerRows?: React.ReactNode;
  externalOnly?: boolean;
  sshEnabled?: boolean;
  remote?: {
    normal: string[]; top: string[]; devices: React.ReactNode;
    render: (id: string, onKeyDown: (event: KeyboardEvent) => void, classes: string) => React.ReactNode;
  };
  sessions: Session[];
  preferences: SidebarPreferences;
  platform: string;
  activities: ReadonlyMap<string, SidebarActivity>;
  activityHints?: ReadonlyMap<string, string>;
  disclosure: ReadonlyMap<string, { open: boolean }>;
  query: string;
  labelFilter?: string;
  highlightQuery: string;
  selected?: string;
  slow?: string;
  available: boolean;
  loading: boolean;
  navigating: boolean;
  drag: { id: string; target?: string; after: boolean; workspaceTarget?: string } | null;
  actions: Actions;
};
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
function IconButton({ title, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return <button type="button" className="icon-button" data-tooltip={title} aria-label={title} {...props}>{children}</button>;
}

export function SidebarTree({ actions, ...props }: Props) {
  const handlers = useRef(actions);
  useLayoutEffect(() => { handlers.current = actions; });
  // A cached row calls the current committed shell action, not an old session closure.
  const callbacks = useMemo<Actions>(() => ({
    navigate: id => handlers.current.navigate(id),
    context: menu => handlers.current.context(menu),
    toggle: key => handlers.current.toggle(key),
    moveSession: (id, target, after) => handlers.current.moveSession(id, target, after),
    moveWorkspace: (id, target, after) => handlers.current.moveWorkspace(id, target, after),
    create: path => handlers.current.create(path),
    createIndependent: () => handlers.current.createIndependent(),
    openProject: trigger => handlers.current.openProject(trigger),
  }), []);
  return <MemoizedTree {...props} actions={callbacks}/>;
}

export function sessionLabelPresentation(labelIds: readonly string[] | undefined, labels: ReadonlyMap<string, SessionLabel>,
  language: 'zh' | 'en', activityDot: React.ReactNode, idle = false) {
  const marker = visibleSessionLabel(labelIds, labels);
  const names = labelIds?.map(id => labels.get(id)?.[language]).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  return {
    description: names ? language === 'zh' ? `标签：${names}` : `Labels: ${names}` : undefined,
    gutter: marker ? <i className="session-label-gutter">
      <span aria-hidden="true">{marker.emoji || <Tag size={13}/>}</span>
      {!idle && activityDot}
    </i> : activityDot,
  };
}

type RowProps = {
  caller?: Caller;
  session: Session; group: string; project: string; language: 'zh' | 'en'; activity: SidebarActivity;
  activityHint?: string;
  selected: boolean; slow: boolean; dragging: boolean; drop?: 'before' | 'after';
  searching: boolean; highlightQuery: string; manual: boolean; previous?: string; next?: string;
  labelIds?: readonly string[]; labels: ReadonlyMap<string, SessionLabel>;
  disabled: boolean; loading: boolean; actions: Actions;
};
const SessionRow = memo(function SessionRow({ session, group, project, language, activity, activityHint, caller, selected, slow, dragging, drop,
  searching, highlightQuery, manual, previous, next, disabled, loading, actions, labelIds, labels }: RowProps) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const title = session.name || session.firstMessage || t('新会话', 'New session');
  const label = activityHint ?? activityLabel(activity, language === 'zh');
  const activityDot = <i className={`session-activity ${activity}`} role={activity === 'idle' ? undefined : 'img'}
    aria-hidden={activity === 'idle' ? true : undefined} aria-label={activity === 'idle' ? undefined : label}/>;
  const { description: tagDescription, gutter } = sessionLabelPresentation(labelIds, labels, language, activityDot, activity === 'idle');
  const live = caller?.live && activity === 'running' ? 'worker-live' : undefined;
  const description = caller ? [t(`发送者：${caller.name}`, `Sender: ${caller.name}`), tagDescription].filter(Boolean).join(' · ') : tagDescription;
  const context = (event: MouseEvent) => {
    event.preventDefault();
    if (loading) return;
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('button');
    const rect = trigger?.getBoundingClientRect();
    actions.context({ type: 'session', id: session.id, x: event.clientX || rect?.left || 8,
      y: event.clientY || rect?.bottom || 8, trigger: trigger ?? undefined });
  };
  return <div data-reorder-id={session.id} data-reorder-kind="session" data-reorder-group={group} data-reorder-title={title}
    data-reorder-locked={!session.path || ['running', 'waiting'].includes(activity)}
    className={`session-row ${selected ? 'selected' : ''} ${dragging ? 'session-dragging' : ''} ${drop ? `drop-${drop}` : ''}`}
    onContextMenu={context}>
    <button aria-current={selected ? 'page' : undefined} disabled={disabled} onClick={() => actions.navigate(session.id)}
      aria-description={description} data-tooltip={title} data-session-modified={session.modified}
      data-session-language={language} data-session-count={session.messageCount} data-session-activity={label}
      data-session-project={searching ? session.cwd : project}
      data-session-preview={searching && session.firstMessage !== title ? session.firstMessage : undefined}
      aria-keyshortcuts={!searching && manual && group !== '__archived__' ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
      onKeyDown={event => {
        if (searching || !manual || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || group === '__archived__') return;
        event.preventDefault();
        const target = event.key === 'ArrowUp' ? previous : next;
        if (target) actions.moveSession(session.id, target, event.key === 'ArrowDown');
      }}>
      {caller && gutter === activityDot ? <i className="worker-caller-mark">
        {caller.mark}
        {activity !== 'idle' && activityDot}
      </i> : gutter}
      {searching || highlightQuery ? <span className={live}>
        <SessionSearchText text={title} query={highlightQuery}/>
        {searching && session.name && session.firstMessage && <small className="session-search-preview"><SessionSearchText text={session.firstMessage} query={highlightQuery}/></small>}
      </span> : <SessionTitleText className={live} sessionId={session.id} title={title} automaticTitle={session.automaticTitle}/>}
      {gutter !== activityDot && caller && <i className="worker-caller-mark inline">{caller.mark}</i>}
      {slow && <span className="session-navigation-spinner" role="status" aria-label={t('正在打开会话', 'Opening conversation')}/>}
    </button>
    <IconButton title={t('更多操作', 'More actions')} aria-haspopup="menu" disabled={loading} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      actions.context({ type: 'session', id: session.id, x: rect.right, y: rect.bottom, trigger: event.currentTarget });
    }}><MoreHorizontal size={15}/></IconButton>
  </div>;
});

const MemoizedTree = memo(function MemoizedTree(props: Props) {
  const { sessions, preferences, platform, activities, disclosure, query, labelFilter = '', highlightQuery, selected, slow,
    available, loading, navigating, drag, actions } = props;
  const t = (cn: string, en: string) => preferences.language === 'zh' ? cn : en;
  const key = (path: string) => normalizedWorkspaceKey(path, platform);
  const title = (path: string) => preferences.workspaceNames?.[key(path)] || basename(path);
  const searching = Boolean(query.trim() || labelFilter), manual = preferences.sessionSort !== 'updated';
  const labels = useMemo(() => new Map(allSessionLabels({ ...EMPTY_SESSION_LABELS,
    custom: preferences.sessionLabels?.custom ?? EMPTY_SESSION_LABELS.custom }).map(label => [label.id, label])),
    [preferences.sessionLabels?.custom]);
  const model = useMemo(() => {
    const groups = new Map<string, { path: string; sessions: Session[] }>();
    for (const path of preferences.workspaces) if (!groups.has(key(path))) groups.set(key(path), { path, sessions: [] });
    const visible = orderSessions(filterSessions(sessions, preferences, query, platform, labelFilter), preferences);
    const independent: Session[] = [];
    for (const session of visible) {
      const group = key(session.workspacePath ?? session.cwd);
      if (session.independent ?? !groups.has(group)) independent.push(session);
      else groups.get(group)?.sessions.push(session);
    }
    return { groups, visible, independent };
  }, [sessions, preferences, query, platform, labelFilter]);
  const { groups, visible, independent } = model;
  const [limits, setLimits] = useState(() => new Map<string, number>());
  const pinned = useMemo(() => new Set(preferences.pinnedWorkspaces ?? []), [preferences.pinnedWorkspaces]);
  const closed = useMemo(() => {
    const result = new Set(preferences.collapsedWorkspaces ?? []);
    for (const [id, { open }] of disclosure) { if (open) result.delete(id); else result.add(id); }
    return result;
  }, [preferences.collapsedWorkspaces, disclosure]);
  const motionKey = useMemo(() => JSON.stringify([preferences.workspaces, preferences.pinnedWorkspaces, props.remote?.top, props.remote?.normal,
    preferences.sessionOrder, preferences.sessionSort, preferences.archivedSessionIds,
    query, labelFilter, labelFilter && visible.map(session => session.id), sessions.map(session => [session.id, session.cwd, session.modified])]),
  [preferences.workspaces, preferences.pinnedWorkspaces, props.remote?.top, props.remote?.normal, preferences.sessionOrder, preferences.sessionSort,
    preferences.archivedSessionIds, query, labelFilter, visible, sessions]);
  const tree = useSidebarMotion(motionKey, limits);
  const rows = (all: Session[], group: string) => {
    const limit = limits.get(group) ?? initialRows;
    const { items, hidden, firstHidden, nextLimit, canCollapse } = sessionPage(all, limit, searching, ({ id }) => {
      const activity = activities.get(id);
      return id === selected || activity === 'running' || activity === 'waiting';
    });
    const changePage = (event: MouseEvent<HTMLButtonElement>) => {
      const button = event.currentTarget;
      const focusId = !event.detail && firstHidden;
      setLimits(current => {
        const next = new Map(current);
        if (hidden) next.set(group, nextLimit);
        else next.delete(group);
        return next;
      });
      if (focusId) requestAnimationFrame(() => {
        if (document.activeElement !== button) return;
        button.parentElement?.querySelector<HTMLButtonElement>(`[data-reorder-id="${CSS.escape(focusId)}"] > button`)?.focus({ preventScroll: true });
      });
    };
    const workspace = groups.get(group);
    const project = workspace ? title(workspace.path) : t('独立会话', 'Independent session');
    return <>
      {items.map((session, index) => <SessionRow key={session.id}
        session={session} group={group} project={project} language={preferences.language} activity={activities.get(session.id) ?? 'idle'}
        caller={props.callers?.get(session.id)}
        activityHint={props.activityHints?.get(session.id)}
        selected={session.id === selected} slow={session.id === slow} dragging={drag?.id === session.id}
        drop={drag?.target === session.id ? drag.after ? 'after' : 'before' : undefined}
        searching={Boolean(query.trim())} highlightQuery={highlightQuery} manual={manual && !searching}
        labels={labels} labelIds={sessionLabelIds(preferences.sessionLabels, session.id)}
        previous={items[index - 1]?.id} next={items[index + 1]?.id}
        disabled={!available || loading && !navigating} loading={loading} actions={actions}/>)}
      {(hidden > 0 || canCollapse) && <button type="button" className="session-page" data-more={hidden > 0}
        aria-description={hidden ? t(`再显示 ${Math.min(hidden, pageSize)} 条会话`, `Show ${Math.min(hidden, pageSize)} more sessions`) : undefined}
        onClick={changePage}>{hidden ? t('展开显示', 'Show more') : t('收起显示', 'Show less')}</button>}
    </>;
  };
  const renderWorkspace = (id: string, index: number, siblings: string[]) => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (searching || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const target = siblings[index + (event.key === 'ArrowUp' ? -1 : 1)];
      if (target) actions.moveWorkspace(id, target, event.key === 'ArrowDown');
    };
    const classes = `workspace-group ${drag?.id === id ? 'session-dragging' : ''} ${drag?.target === id ? drag.after ? 'drop-after' : 'drop-before' : ''}`;
    const group = groups.get(id);
    if (!group) return props.remote?.render(id, onKeyDown, classes);
    if (searching && !group.sessions.length) return null;
    const expanded = searching || !closed.has(id);
    return <section key={id} className={`${classes} ${drag?.workspaceTarget === group.path ? 'session-drop-target' : ''}`}
      aria-label={group.path} data-session-workspace={group.path} data-reorder-id={id} data-reorder-kind="workspace"
      data-reorder-group={pinned.has(id) ? '__pinned__' : '__projects__'} data-reorder-title={title(group.path)}>
      <div className={`workspace-heading ${id === key(preferences.workspace ?? '') ? 'current' : ''}`}
        onContextMenu={event => {
          event.preventDefault();
          actions.context({ type: 'workspace', id: group.path, x: event.clientX, y: event.clientY,
            trigger: event.currentTarget.querySelector<HTMLButtonElement>('.workspace-toggle') ?? undefined });
        }}>
        <button className="workspace-toggle" aria-label={title(group.path)} aria-expanded={expanded}
          data-tooltip={title(group.path)} data-tooltip-project={group.path} data-project-language={preferences.language}
          aria-disabled={searching || undefined} onClick={() => { if (!searching) actions.toggle(id); }}
          aria-keyshortcuts={searching ? undefined : 'Alt+ArrowUp Alt+ArrowDown'} onKeyDown={onKeyDown}>
          {expanded ? <FolderOpen size={15}/> : <Folder size={15}/>}<span><SessionSearchText text={title(group.path)} query={highlightQuery}/></span></button>
        <IconButton title={t(`在 ${basename(group.path)} 新建会话`, `New session in ${basename(group.path)}`)}
          disabled={!available || loading} onClick={() => actions.create(group.path)}><Plus size={15}/></IconButton>
        <IconButton title={t('更多操作', 'More actions')} aria-haspopup="menu" onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          actions.context({ type: 'workspace', id: group.path, x: rect.right, y: rect.bottom, trigger: event.currentTarget });
        }}><MoreHorizontal size={15}/></IconButton>
      </div>
      <div className="workspace-disclosure" aria-hidden={!expanded} inert={!expanded}>
        <div className="workspace-sessions">{rows(group.sessions, id)}{!group.sessions.length && <span className="workspace-empty">{t('暂无会话', 'No sessions yet')}</span>}</div>
      </div>
    </section>;
  };
  const independentExpanded = searching || !closed.has('__independent__');
  const pinnedRows = (props.remote?.top ?? [...pinned].filter(id => groups.has(id))).map(renderWorkspace);
  const normalRows = (props.remote?.normal ?? [...groups.keys()].filter(id => !pinned.has(id))).map(renderWorkspace);
  const emptyIndependent = !searching && independent.length === 0;
  const independentLabel = t('独立会话', 'Independent sessions');
  const createIndependentLabel = emptyIndependent ? t('新建独立会话', 'New independent session') : undefined;
  return <nav ref={tree} className={`workspace-tree ${drag ? 'is-reordering' : ''}`} aria-label={t('工作区与会话', 'Workspaces and sessions')}
    onScroll={event => { event.currentTarget.dataset.scrolled = String(event.currentTarget.scrollTop > 0); }}>
    {!props.externalOnly && <>
    {searching && <div className="session-search-status" role="status">{t(`找到 ${visible.length} 个会话`, `${visible.length} sessions found`)}</div>}
    {searching && !visible.length && !props.workerRows && <p className="list-empty">{t('没有匹配的会话', 'No matching sessions')}</p>}
    {(!searching || independent.length > 0) && <section className="workspace-group independent-group" aria-label={independentLabel}>
      <div className="workspace-heading"><button type="button" className="workspace-toggle" aria-label={independentLabel}
        aria-expanded={emptyIndependent ? undefined : independentExpanded} aria-description={createIndependentLabel}
        data-tooltip={createIndependentLabel} disabled={emptyIndependent && (!available || loading)}
        aria-disabled={searching || undefined} onClick={() => {
          if (searching) return;
          if (emptyIndependent) actions.createIndependent();
          else actions.toggle('__independent__');
        }}><MessageSquare size={15}/>
        <span><SessionSearchText text={independentLabel} query={highlightQuery}/></span><small>{independent.length}</small></button></div>
      {!emptyIndependent && <div className="workspace-disclosure" aria-hidden={!independentExpanded} inert={!independentExpanded}><div className="workspace-sessions">{rows(independent, '__independent__')}</div></div>}
    </section>}
    </>}
    {props.workerRows}
    {!props.externalOnly && <>
    {pinnedRows.some(Boolean) && <div className="pinned-projects">
      <div className="section-label">{t('置顶', 'Pinned')}</div>
      {pinnedRows}
    </div>}
    {(!searching || normalRows.some(Boolean)) && <div className="section-label">{t('项目', 'Projects')}
      <IconButton title={t('添加工作区', 'Add workspace')} disabled={!available || loading} aria-haspopup={props.sshEnabled ? 'menu' : undefined}
        onClick={event => actions.openProject(event.currentTarget)}><Plus size={15}/></IconButton></div>}
    {normalRows}
    {!searching && !groups.size && !normalRows.length && !pinnedRows.length && <button disabled={!available || loading} onClick={() => actions.openProject()}><FolderOpen size={15}/>{t('打开项目', 'Open project')}</button>}
    {props.remote?.devices}
    </>}
  </nav>;
});
