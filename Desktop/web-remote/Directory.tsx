import { useRef, useState, type ReactNode } from 'react';
import { Folder, FolderOpen, MessageSquare, Plus, RefreshCw, Search, Unlink, X } from 'lucide-react';
import { DisclosureChevron } from '../src/DisclosureChevron';
import { SessionSearchText } from '../src/SessionSearchText';
import type { WebRemoteActivityStatus, WebRemoteCatalog } from '../src/web-remote';
import { taskLabel } from './TaskActivity';
import '../src/session-search.css';

type Session = WebRemoteCatalog['sessions'][number];
type Project = WebRemoteCatalog['projects'][number];
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

export function Directory({ catalog, selected, activity, activityUnavailable, busy, preview, error, select, create, refresh, disconnect, close,
  footerAction, utilities, language = 'zh' }: {
  catalog?: WebRemoteCatalog; selected?: Session; activity?: ReadonlyMap<string, WebRemoteActivityStatus>;
  activityUnavailable: boolean; busy: boolean; preview?: true; error?: string; language?: 'zh' | 'en';
  select(session: Session): void; create(project: Project): void; refresh?(): void; disconnect?(): void; close(): void;
  footerAction?: ReactNode; utilities?: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [groups, setGroups] = useState<ReadonlyMap<string, boolean>>(new Map());
  const zh = language === 'zh';
  const refreshLabel = zh ? '刷新目录' : 'Refresh sessions';
  const closeLabel = zh ? '关闭会话目录' : 'Close sessions';
  const disconnectLabel = preview ? (zh ? '重置演示' : 'Reset preview') : (zh ? '断开此设备' : 'Disconnect device');
  const status = preview ? (zh ? '模拟数据' : 'Sample data')
    : activityUnavailable ? (zh ? '状态暂不可用' : 'Status unavailable') : (zh ? '局域网已连接' : 'LAN connected');
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  const hasQuery = terms.length > 0;
  const visible = catalog?.projects.flatMap(project => {
    const label = project.independent ? (zh ? '独立会话' : 'Independent chats') : project.name;
    const rows = catalog.sessions.filter(session => session.projectId === project.id
      && terms.every(term => normalize(session.name).includes(term) || normalize(label).includes(term)));
    if (hasQuery && !rows.length) return [];
    return [{ project, label, rows }];
  });
  return <section className="web-directory" data-utilities={!!utilities} aria-label={zh ? '项目与会话' : 'Projects and chats'}>
    <header className="web-section-heading"><h2>{zh ? '会话' : 'Chats'}</h2>
      {refresh && <button type="button" className="icon-button" title={refreshLabel} aria-label={refreshLabel} disabled={busy} onClick={refresh}><RefreshCw size={16}/></button>}
      <button type="button" className="icon-button" title={closeLabel} aria-label={closeLabel} onClick={close}><X size={18}/></button>
    </header>
    <div className="web-directory-search session-search-outline">
      <Search size={15} aria-hidden="true"/>
      <input ref={search} type="search" aria-label={zh ? '搜索会话' : 'Search chats'} placeholder={zh ? '搜索会话或项目' : 'Search chats or projects'} value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
            event.preventDefault();
            setQuery('');
          }
        }}/>
      <button type="button" className="icon-button web-directory-search-clear" data-visible={Boolean(query)}
        aria-label={zh ? '清除搜索' : 'Clear search'} onClick={() => { setQuery(''); search.current?.focus(); }}><X size={15}/></button>
    </div>
    {utilities}
    <div className="web-directory-list">
      {error && <p className="web-empty" role="alert">{error}</p>}
      {!catalog && busy && <p className="web-empty" role="status">{zh ? '正在读取会话…' : 'Loading chats…'}</p>}
      {!visible?.length && catalog && <p className="web-empty">{hasQuery ? (zh ? '没有匹配的会话' : 'No matching chats')
        : (zh ? '暂无已授权的项目' : 'No authorized projects')}</p>}
      {visible?.map(({ project, label, rows }) => {
        const expanded = hasQuery || (groups.get(project.id) ?? (project.independent || !selected || selected.projectId === project.id));
        const GroupIcon = project.independent ? MessageSquare : expanded ? FolderOpen : Folder;
        const blockId = `web-project-${project.id}`;
        const createLabel = project.independent ? (zh ? '新建独立会话' : 'New independent chat')
          : (zh ? `在 ${label} 新建会话` : `New chat in ${label}`);
        return <section className={`web-project workspace-group${project.independent ? ' independent-group' : ''}`}
          key={project.id} aria-label={label}>
          <div className="workspace-heading">
            <button type="button" className="workspace-toggle web-project-toggle" aria-expanded={expanded} aria-controls={blockId} aria-disabled={hasQuery || undefined}
              onClick={() => { if (!hasQuery) setGroups(previous => new Map(previous).set(project.id, !expanded)); }}>
              <GroupIcon size={17}/><span><SessionSearchText text={label} query={query}/></span>
              <small>{rows.length}</small><DisclosureChevron/>
            </button>
            {project.canCreate && <button type="button" className="icon-button web-project-new"
              title={project.independent ? createLabel : zh ? '新建会话' : 'New chat'} aria-label={createLabel}
              onClick={() => {
                if (project.independent) setGroups(previous => new Map(previous).set(project.id, true));
                create(project);
              }}><Plus size={16}/></button>}
          </div>
          <div id={blockId} className="web-project-body" data-open={expanded} inert={!expanded}>
            <div>
              <ul>{rows.map(session => {
                const state = activity?.get(session.id);
                return <li className="session-row" key={session.id}>
                  <button type="button" className="web-session-link" aria-current={selected?.id === session.id ? 'page' : undefined}
                    onClick={() => select(session)}>
                    {state && <i className={`web-session-dot ${state}`} aria-label={taskLabel(state, language)} role="img"/>}
                    <span title={session.name}><SessionSearchText text={session.name} query={query}/></span>
                  </button>
                </li>;
              })}</ul>
              {!rows.length && <p className="web-empty">{zh ? '暂无可见会话' : 'No visible chats'}</p>}
            </div>
          </div>
        </section>;
      })}
      {catalog?.truncated && <p className="web-empty">{zh ? '目录仅显示部分会话' : 'Only some chats are shown'}</p>}
    </div>
    <footer className="web-directory-footer">
      <span><i data-offline={activityUnavailable || (preview && !disconnect)}/>{status}</span>
      {(footerAction || disconnect) && <div className="web-directory-footer-actions">
        {footerAction}
        {disconnect && <button type="button" className="icon-button" title={disconnectLabel} aria-label={disconnectLabel}
          disabled={busy} onClick={disconnect}><Unlink size={16}/></button>}
      </div>}
    </footer>
  </section>;
}
