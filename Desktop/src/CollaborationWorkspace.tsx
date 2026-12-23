import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, GitBranch, GitCommitHorizontal, RotateCw, Search, Settings2, type LucideIcon } from 'lucide-react';
import { DisclosureChevron } from './DisclosureChevron';
import { GitHubMark } from './github-workspace-ui';
import './plugin-workspace.css';
import './github-workspace.css';

type Translate = (zh: string, en: string) => string;
export const CollaborationBusy = createContext<(busy: boolean) => void>(() => {});

export function CollaborationWorkspace({ platform, t, location, busy, refreshing, onClose, onRefresh, onSettings, children }: {
  platform: 'GitHub' | 'GitLab'; t: Translate; busy: boolean; refreshing: boolean;
  location?: { repository: string; branch?: string; account?: string; expanded: boolean; controls: string; toggle?(): void };
  onClose(): void; onRefresh(): void; onSettings(): void; children: ReactNode;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const reportBusy = useContext(CollaborationBusy);
  useLayoutEffect(() => {
    reportBusy(busy);
    return () => reportBusy(false);
  }, [busy, reportBusy]);
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  const lab = platform === 'GitLab';
  const backLabel = t('返回工作区', 'Back to workspace');
  return <section className={`plugin-workspace github-workspace${lab ? ' gitlab-workspace' : ''}`}
    aria-label={t(`${platform} 工作区`, `${platform} workspace`)} aria-busy={busy || refreshing}>
    <header className="plugin-workspace-header">
      <button type="button" ref={back} className="icon-button" aria-label={lab ? backLabel : t('关闭 GitHub 工作区', 'Close GitHub workspace')}
        data-tooltip={backLabel} disabled={busy} onClick={onClose}><ArrowLeft size={18}/></button>
      {lab ? <span className="gitlab-mark" style={{ width: 22, height: 22 }} aria-hidden="true"/> : <GitHubMark size={22}/>}
      <div className="plugin-workspace-identity"><h1>{platform}</h1></div>
      {location && <button type="button" className="git-workbench-location" aria-expanded={location.expanded}
        aria-controls={location.controls} disabled={!location.toggle} onClick={location.toggle}>
        <strong className="github-grow">{location.repository}</strong>
        {location.branch && <bdi><GitBranch size={13}/> {location.branch}</bdi>}
        <span>{location.account ?? t('未选账户', 'No account selected')}</span>
        <DisclosureChevron/>
      </button>}
      <button type="button" className="icon-button" title={t('刷新', 'Refresh')} onClick={onRefresh} disabled={busy || refreshing}><RotateCw size={15}/></button>
      <button type="button" className="icon-button" title={t('账户设置', 'Account settings')} onClick={onSettings} disabled={busy}><Settings2 size={16}/></button>
    </header>
    <div className="github-workspace-body">{children}</div>
  </section>;
}

export function RepositoryTabs<T extends string>({ label, tabs, current, disabled, onChange }: {
  label: string; tabs: readonly (readonly [T, string, LucideIcon])[]; current: T; disabled: boolean; onChange(id: T): void;
}) {
  return <nav className="git-workbench-tabs github-root-tabs" aria-label={label}>
    {tabs.map(([id, text, Icon]) => <button type="button" key={id} aria-current={current === id ? 'page' : undefined}
      disabled={disabled} onClick={() => onChange(id)}><Icon size={14}/>{text}</button>)}
  </nav>;
}

export function useRequestLayout(selected: boolean) {
  const pane = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 760));
    observer.observe(pane.current!);
    return () => observer.disconnect();
  }, []);
  const split = wide && selected;
  return { pane, split, className: `github-stack github-pulls${split ? ' is-split' : ''}` };
}

export function RequestFilters<T extends string>({ kind, t, options, filter, onFilter, search, onSearch, lookup, onOpen, disabled }: {
  kind: 'PR' | 'MR'; t: Translate; options: readonly (readonly [T, string])[]; filter: T; onFilter(value: T): void;
  search: string; onSearch(value: string): void; lookup?: number; onOpen(): void; disabled: boolean;
}) {
  const prefix = kind === 'PR' ? '#' : '!';
  return <>
    <div className="workbench-segmented github-pr-filters" role="group" aria-label={t(`${kind} 状态`, `${kind} status`)}>
      {options.map(([state, label]) => <button type="button" key={state} aria-pressed={filter === state}
        onClick={() => { if (filter !== state) { onFilter(state); onSearch(''); } }}>{label}</button>)}
    </div>
    <form className="github-row github-pr-search" onSubmit={event => { event.preventDefault(); if (!disabled) onOpen(); }}>
      <label className="github-field github-grow">
        <Search size={15}/>
        <input type="search" value={search} aria-label={t(`按编号打开 ${kind} 或筛选本页`, `Open ${kind} by number or filter this page`)}
          placeholder={t(`${kind} 编号或筛选本页`, `${kind} ${prefix} or filter this page`)} onChange={event => onSearch(event.target.value)}/>
      </label>
      {lookup !== undefined && <button type="submit" disabled={disabled} className="icon-button" aria-label={t(`查询 ${kind}`, `Look up ${kind}`)}
        title={t(`打开 ${prefix}${lookup}`, `Open ${prefix}${lookup}`)}><ArrowRight size={16}/></button>}
    </form>
  </>;
}

export function RequestEntry({ title, state, selected, disabled, summary, children, onOpen }: {
  title: string; state: string; selected: boolean; disabled: boolean; summary: string; children: ReactNode;
  onOpen(button: HTMLButtonElement): void;
}) {
  return <button type="button" className="github-pr-entry" data-pr={state} aria-current={selected ? 'page' : undefined}
    disabled={disabled} onClick={event => onOpen(event.currentTarget)}>
    <strong>{title}</strong><span>{summary}</span><span className="github-route">{children}</span>
  </button>;
}

export function RequestSummary({ state, label, author, route, head, children }: {
  state: string; label: string; author?: string; route: ReactNode; head: string; children?: ReactNode;
}) {
  return <div className="github-route">
    <span className="github-pr-state" data-pr={state}>{label}</span>
    {author && <strong>@{author}</strong>}
    {route}
    {head && <span className="github-muted" title={head}><GitCommitHorizontal size={14}/> {head.slice(0, 8)}</span>}
    {children}
  </div>;
}

export function RequestSections<T extends string>({ label, sections, current, onChange }: {
  label: string; sections: readonly (readonly [T, string])[]; current: T; onChange(section: T): void;
}) {
  return <nav className="git-workbench-tabs github-pr-sections" aria-label={label}>
    {sections.map(([id, name]) => <button type="button" key={id} aria-current={current === id ? 'page' : undefined}
      onClick={() => onChange(id)}>{name}</button>)}
  </nav>;
}

export function Pagination({ page, result, setPage, t, busy }: {
  page: number; result: { complete: boolean }; setPage(page: number): void; t: Translate; busy?: boolean;
}) {
  if (page === 1 && result.complete) return null;
  return <div className="github-row">
    <button type="button" className="github-button" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}><ChevronLeft size={13}/>{t('上一页', 'Previous')}</button>
    <span className="github-mono">{t(`第 ${page} 页`, `Page ${page}`)}</span>
    <button type="button" className="github-button" disabled={result.complete || busy} onClick={() => setPage(page + 1)}>{t('下一页', 'Next')}<ChevronRight size={13}/></button>
  </div>;
}
