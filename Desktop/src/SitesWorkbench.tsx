import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Compass, Folder, FolderOpen, Globe, History, KeyRound, MessageSquare, Monitor, Pencil, Plus, RotateCw, Smartphone } from 'lucide-react';
import { WorkbenchSearch } from './WorkbenchSearch';
import { AppMenu, type AppMenuItem } from './AppMenu';
import type { DesktopBridge, SiteIssue, SiteResult, StepSite, StepSiteDetail } from './contracts';
import { DisclosureChevron } from './DisclosureChevron';
import { IconButton } from './IconButton';
import { PageLoadingState } from './PageLoadingState';
import { SiteIcon } from './SiteIcon';
import { StepPageSettings } from './StepPageSettings';
import './sites-workbench.css';

type Translate = (cn: string, en: string) => string;
type DraftChoice = { workspace?: string; chooseFolder?: boolean };
const issueText = (issue: SiteIssue, t: Translate) => ({
  setup: t('请先准备 StepPage。', 'Set up StepPage first.'),
  disabled: t('StepPage 已在 MCP 设置中停用。', 'StepPage is disabled in MCP settings.'),
  configuration: t('检测到自定义 StepPage 连接。站点工作台只使用客户端准备的官方运行文件。', 'A custom StepPage connection was found. This workbench uses only the official runtime set up by Desktop.'),
  authorization: t('未能授权 StepPage，请检查 API Key。', 'StepPage authorization failed. Check your API key.'),
  unavailable: t('暂时无法连接 StepPage，请稍后重试。', 'StepPage is unavailable. Try again in a moment.'),
  'invalid-response': t('StepPage 返回的数据无法读取。请刷新重试。', 'The StepPage response could not be read. Refresh to try again.'),
  'not-found': t('此站点已不存在或当前账号无权访问。', 'This site is gone or is not accessible to this account.'),
  preview: t('无法安全打开此预览。请检查站点地址或重试。', 'This preview could not be opened safely. Check the address or try again.'),
})[issue];

function siteState(site: StepSite, t: Translate) {
  return site.state === 'published' ? t('已发布', 'Published') : site.state === 'offline' ? t('已下线', 'Offline') : t('未发布', 'Unpublished');
}

function dateLabel(value: number | undefined, language: string) {
  return value ? new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value) : '';
}

function SiteListIcon({ site, bridge }: { site: StepSite; bridge: DesktopBridge }) {
  const slot = useRef<HTMLSpanElement>(null);
  const [source, setSource] = useState<string>();
  useEffect(() => {
    const element = slot.current;
    if (!element || site.state !== 'published' || !site.liveUrl) return;
    let current = true;
    const load = () => {
      void bridge.siteFavicon(site.id).then(value => { if (current) setSource(value); }).catch(() => {});
    };
    const observer = new IntersectionObserver(entries => {
      if (!current || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  }, [bridge, site.id, site.liveUrl, site.state]);
  return <span className="sites-mark workbench-item-mark" ref={slot} aria-hidden="true"><SiteIcon size={19} source={source}/></span>;
}

function Preview({ bridge, site, version, isMobile, blocked, t }: {
  bridge: DesktopBridge; site: StepSite; version?: string; isMobile: boolean; blocked: boolean; t: Translate;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState(0);
  const [live, setLive] = useState<{ key: string; result?: SiteResult<null> }>();
  const enabled = version !== undefined || site.state === 'published' && Boolean(site.liveUrl);
  useEffect(() => {
    if (!enabled) { setLive(undefined); return; }
    const key = crypto.randomUUID();
    let current = true;
    setLive({ key });
    void bridge.sitePreview(key, site.id, version).catch((): SiteResult<null> => ({ ok: false, issue: 'preview' }))
      .then(result => { if (current) setLive({ key, result }); });
    return () => { current = false; void bridge.sitePreviewClose(key).catch(() => {}); };
  }, [bridge, enabled, site.id, version, request]);
  const key = live?.key, ready = live?.result?.ok === true;
  useLayoutEffect(() => {
    const element = mount.current;
    if (!key || !element || !ready || blocked) {
      if (key) void bridge.sitePreviewLayout(key, null).catch(() => {});
      return;
    }
    const layout = () => {
      const rect = element.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight + 1;
      void bridge.sitePreviewLayout(key, visible ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null).catch(() => {});
    };
    const observer = new ResizeObserver(layout);
    observer.observe(element);
    observer.observe(document.body);
    window.addEventListener('resize', layout);
    window.addEventListener('scroll', layout, true);
    const frame = requestAnimationFrame(layout);
    return () => {
      observer.disconnect(); cancelAnimationFrame(frame);
      window.removeEventListener('resize', layout);
      window.removeEventListener('scroll', layout, true);
      void bridge.sitePreviewLayout(key, null).catch(() => {});
    };
  }, [blocked, bridge, isMobile, key, ready]);
  return <div className="sites-preview-shell" data-mobile={isMobile}>
    <div className="sites-preview-mount" ref={mount} aria-label={t('站点预览', 'Site preview')}>
      {!enabled ? <div className="sites-empty"><Globe size={23}/><span>{t('暂无线上预览，选择一个历史版本。', 'No live preview. Select a version from history.')}</span></div>
        : !live?.result ? <div className="sites-empty" role="status">{t('正在打开预览…', 'Opening preview...')}</div>
        : !live.result.ok ? <div className="sites-empty" role="alert">{issueText(live.result.issue, t)}
          <button onClick={() => { setLive(undefined); setRequest(value => value + 1); }}><RotateCw size={14}/>{t('重试', 'Retry')}</button></div> : null}
    </div>
  </div>;
}

export function SitesWorkbench({ bridge, language, busy, blocked, workspaces, onClose, onMcp, onDraft, onReview }: {
  bridge: DesktopBridge; language: string; busy: boolean; blocked: boolean; workspaces: { path: string; label: string }[];
  onClose(): void; onMcp(): void; onDraft(id: string | undefined, choice: DraftChoice): Promise<boolean>; onReview?: () => void;
}) {
  const t: Translate = (cn, en) => language === 'zh' ? cn : en;
  const root = useRef<HTMLElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const draftTrigger = useRef<HTMLButtonElement>(null);
  const projectTrigger = useRef<HTMLButtonElement>(null);
  const [list, setList] = useState<SiteResult<StepSite[]>>();
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<StepSite>();
  const [detail, setDetail] = useState<SiteResult<StepSiteDetail>>();
  const [version, setVersion] = useState<string>();
  const [mobile, setMobile] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [authorization, setAuthorization] = useState(false);
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionIssue, setActionIssue] = useState<SiteIssue>();
  const [draft, setDraft] = useState<{ id?: string; name?: string }>();
  const [draftPending, setDraftPending] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [workspace, setWorkspace] = useState('');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const closeProjectMenu = useCallback(() => setProjectMenuOpen(false), []);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const revision = ++request.current;
    setLoading(true); setActionIssue(undefined);
    const result = await bridge.siteList().catch((): SiteResult<StepSite[]> => ({ ok: false, issue: 'unavailable' }));
    if (revision !== request.current) return;
    setList(result); setLoading(false);
  }, [bridge]);
  useEffect(() => { void reload(); return () => { request.current++; }; }, [reload]);
  useLayoutEffect(() => {
    const surface = root.current;
    surface?.focus({ preventScroll: true });
    return () => {
      if (!surface?.contains(document.activeElement)) return;
      const entry = document.querySelector<HTMLButtonElement>('.sites-entry');
      (entry?.getClientRects().length && !entry.closest('[inert]') ? entry
        : document.querySelector<HTMLButtonElement>('.window-sidebar-toggle'))?.focus();
    };
  }, []);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    void bridge.siteDetail(selected.id).catch((): SiteResult<StepSiteDetail> => ({ ok: false, issue: 'unavailable' }))
      .then(result => { if (active) setDetail(result); });
    return () => { active = false; };
  }, [bridge, selected, previewRevision]);
  useLayoutEffect(() => { if (selected) detailHeading.current?.focus({ preventScroll: true }); }, [selected]);
  const closeDetail = () => {
    const id = selected?.id;
    setSelected(undefined); setDetail(undefined); setVersion(undefined); setActionIssue(undefined);
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>(`[data-site-id="${id}"]`)?.focus());
  };
  const closeDraft = () => {
    closeProjectMenu(); setDraft(undefined); setDraftError(false);
    requestAnimationFrame(() => draftTrigger.current?.focus());
  };
  const startDraft = (trigger: HTMLButtonElement, site?: StepSite) => {
    draftTrigger.current = trigger;
    closeProjectMenu();
    setDraft({ id: site?.id, name: site?.name }); setWorkspace(site ? '' : 'independent'); setDraftError(false);
  };
  const issue = list && !list.ok ? list.issue : undefined;
  const showAuth = authorization || issue === 'authorization';
  const filtered = list?.ok ? list.value.filter(item =>
    [item.name, item.slug, item.liveUrl, item.id].some(value => value?.toLowerCase().includes(query.trim().toLowerCase()))) : [];
  const showListControls = !selected && !draft && list?.ok && !showAuth;
  const projectLabel = t('项目', 'Project');
  const projectOptions: AppMenuItem[] = draft ? [
    ...(draft.id ? [] : [{ id: 'independent', label: t('独立会话', 'Independent conversation'), icon: <MessageSquare size={16}/> }]),
    ...workspaces.map(project => ({ id: `project:${project.path}`, label: project.label, icon: <Folder size={16}/> })),
    { id: 'choose', label: t('选择本地文件夹…', 'Choose a local folder...'), icon: <FolderOpen size={16}/> },
  ] : [];
  const activeSite = detail?.ok ? detail.value.site : undefined;
  const openExternal = async (id: string) => {
    setActionIssue(undefined);
    const result = await bridge.siteOpenExternal(id).catch((): SiteResult<null> => ({ ok: false, issue: 'preview' }));
    if (!result.ok) setActionIssue(result.issue);
  };

  return <section className="sites-workbench workbench-surface" ref={root} tabIndex={-1} aria-label={t('站点', 'Sites')}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || saving || draftPending) return;
      if (event.target instanceof Element && event.target.matches('input')) return;
      event.stopPropagation();
      if (projectMenuOpen) closeProjectMenu();
      else if (draft) closeDraft(); else if (authorization) setAuthorization(false); else if (selected) closeDetail(); else onClose();
    }}>
    <header className="workbench-heading workbench-column" data-list={Boolean(showListControls)}>
      <div className="workbench-title">
        <IconButton title={selected ? t('返回站点列表', 'Back to sites') : t('返回会话', 'Back to conversation')}
          onClick={selected ? closeDetail : onClose}><ArrowLeft size={17}/></IconButton>
        {selected ? <><span className="workbench-breadcrumb">{t('站点', 'Sites')}</span><h1 ref={detailHeading} tabIndex={-1}>{activeSite?.name ?? selected.name}</h1></>
          : <><Compass size={20} aria-hidden="true"/><h1>{t('站点', 'Sites')}</h1></>}
        {showListControls && <span className="workbench-count" role="status">{loading ? t('刷新中…', 'Refreshing...')
          : t(`${filtered.length} 个站点`, `${filtered.length} ${filtered.length === 1 ? 'site' : 'sites'}`)}</span>}
      </div>
      {showListControls && <WorkbenchSearch label={t('搜索站点', 'Search sites')} clearLabel={t('清除搜索', 'Clear search')} value={query} onChange={setQuery}/>}
      {!selected && <div className="workbench-actions">
        {list?.ok && <IconButton title={t('更换 StepPage API Key', 'Replace StepPage API key')} onClick={() => {
          setAuthorization(value => !value); setSecret(''); setActionIssue(undefined);
        }}><KeyRound size={15}/></IconButton>}
        <IconButton title={t('刷新站点', 'Refresh sites')} disabled={loading || saving} onClick={() => void reload()}><RotateCw size={15}/></IconButton>
        {list?.ok && !showAuth && <button className="primary" onClick={event => startDraft(event.currentTarget)} disabled={draftPending}><Plus size={16}/>{t('新建站点', 'New site')}</button>}
      </div>}
      {selected && <div className="workbench-actions">
        {activeSite?.state === 'published' && activeSite.liveUrl && <IconButton title={t('在浏览器中打开线上站点', 'Open live site in browser')}
          onClick={() => void openExternal(activeSite.id)}><ArrowUpRight size={16}/></IconButton>}
        <button type="button" onClick={event => startDraft(event.currentTarget, activeSite ?? selected)} disabled={!activeSite || draftPending}>
          <Pencil size={15}/>{t('在会话中修改', 'Edit in conversation')}</button>
      </div>}
    </header>
    {onReview && <div className="approval-notice"><span>{t('当前会话有待确认的操作', 'The current conversation is awaiting approval')}</span>
      <button onClick={onReview}>{t('查看', 'Review')}</button></div>}
    {actionIssue && <div className="sites-action-error" role="alert">{issueText(actionIssue, t)}</div>}
    {draft ? <form className="sites-form sites-draft-form workbench-column" onSubmit={async event => {
      event.preventDefault();
      if (!workspace || draftPending) return;
      setDraftPending(true); setDraftError(false);
      const choice = workspace === 'choose' ? { chooseFolder: true }
        : workspace === 'independent' ? {} : { workspace: workspace.slice(8) };
      try { await onDraft(draft.id, choice); } catch { setDraftError(true); }
      finally { setDraftPending(false); }
    }}>
      <h2>{draft.id ? t('选择站点的源代码项目', 'Choose the site’s source project') : t('选择新会话的项目', 'Choose a project for the new conversation')}</h2>
      {draft.id && <p>{t('需选择已有源文件的项目。线上预览不会恢复源文件。', 'Choose the project with the existing source files. The live preview does not restore source files.')}</p>}
      <label id="sites-project-label" htmlFor="sites-project">{projectLabel}</label>
      <button id="sites-project" type="button" className="sites-project-trigger form-focus-trigger"
        autoFocus ref={projectTrigger} disabled={draftPending} aria-labelledby="sites-project-label sites-project-value"
        aria-haspopup="menu" aria-expanded={projectMenuOpen && !blocked}
        onClick={() => setProjectMenuOpen(open => !open)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setProjectMenuOpen(true); }
        }}>
        <span id="sites-project-value">{projectOptions.find(option => option.id === workspace)?.label ?? t('选择项目', 'Choose project')}</span>
        <DisclosureChevron/>
      </button>
      <AppMenu anchor={projectTrigger} open={projectMenuOpen && !blocked} label={projectLabel}
        items={projectOptions} selected={workspace} onSelect={setWorkspace} onClose={closeProjectMenu} maxVisibleItems={6}
        field={{ language: language === 'zh' ? 'zh' : 'en', scrollLabel: t('滚动项目列表', 'Scroll projects') }}/>
      {draftError && <p role="alert">{t('无法创建会话草稿，请重试。', 'Could not create the conversation draft. Try again.')}</p>}
      <div className="workbench-actions">
        <button type="button" onClick={closeDraft} disabled={draftPending}>{t('取消', 'Cancel')}</button>
        <button className="primary" type="submit" disabled={!workspace || draftPending}>{draftPending ? t('正在打开…', 'Opening...') : t('打开会话草稿', 'Open conversation draft')}</button>
      </div>
    </form> : selected ? <>
      {!detail ? <PageLoadingState pending message={t('正在读取站点和版本…', 'Loading site and versions...')}>{null}</PageLoadingState>
        : !detail.ok ? <div className="sites-empty" role="alert">{issueText(detail.issue, t)}<button onClick={() => {
          setDetail(undefined); setPreviewRevision(value => value + 1);
        }}><RotateCw size={14}/>{t('重试', 'Retry')}</button></div>
        : <div className="sites-detail">
          <div className="sites-preview">
            <div className="sites-preview-bar">
              <span>{version ? detail.value.versions.find(item => item.id === version)?.label : t('线上版本', 'Live version')}</span>
              <div className="sites-view-mode" role="group" aria-label={t('预览尺寸', 'Preview size')}>
                <IconButton title={t('桌面预览', 'Desktop preview')} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor size={16}/></IconButton>
                <IconButton title={t('手机预览', 'Mobile preview')} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone size={16}/></IconButton>
              </div>
            </div>
            <Preview key={`${selected.id}:${version ?? 'live'}`} bridge={bridge} site={detail.value.site} version={version}
              isMobile={mobile} blocked={blocked} t={t}/>
          </div>
          <aside className="sites-history" aria-label={t('历史版本', 'Version history')}>
            <h2><History size={16}/>{t('历史版本', 'Version history')}</h2>
            <div className="sites-version-list">
              <button aria-pressed={!version} onClick={() => setVersion(undefined)}>{t('线上版本', 'Live version')}</button>
              {detail.value.versions.map(item => <button key={item.id} disabled={item.revoked}
                aria-pressed={version === item.id} onClick={() => setVersion(item.id)}>
                <b>{item.label}</b>
                <small>{[item.revoked ? t('预览已撤销', 'Preview revoked') : item.live || item.id === detail.value.site.liveVersionId
                  ? t('线上', 'Live') : '', dateLabel(item.createdAt, language)].filter(Boolean).join(' · ')}</small>
              </button>)}
              {!detail.value.versions.length && <p>{t('暂无历史版本', 'No versions yet')}</p>}
            </div>
          </aside>
        </div>}
    </> : <PageLoadingState pending={!list && loading} message={t('正在读取站点…', 'Loading sites...')}>
      <div className="sites-list-body workbench-column">
        {issue === 'setup' ? <StepPageSettings bridge={bridge} language={language} preinstalled workbench busy={busy} onPrepared={reload}/>
          : showAuth ? <form className="sites-form sites-key-form" onSubmit={async event => {
            event.preventDefault(); if (saving || !secret.trim()) return;
            setSaving(true); setActionIssue(undefined);
            try {
              const result = await bridge.siteSaveKey(secret);
              if (result.ok) { setAuthorization(false); await reload(); }
              else setActionIssue(result.issue);
            } catch { setActionIssue('unavailable'); }
            finally { setSaving(false); setSecret(''); }
          }}>
            <h2>{t('授权 StepPage', 'Authorize StepPage')}</h2>
            <p>{t('输入有权访问这些站点的阶跃 API Key。它只保存到 StepPage 的 MCP 配置，不使用当前会话的登录凭据。', 'Enter a Step API key with access to these sites. It is saved only in the StepPage MCP configuration; conversation credentials are not used.')}</p>
            <label htmlFor="sites-key">STEPFUN_API_KEY</label>
            <input id="sites-key" type="password" autoComplete="off" spellCheck={false} value={secret} maxLength={8192}
              onChange={event => setSecret(event.target.value)} disabled={saving}/>
            <div className="workbench-actions">
              {authorization && <button type="button" onClick={() => { setAuthorization(false); setSecret(''); }} disabled={saving}>{t('取消', 'Cancel')}</button>}
              <button className="primary" type="submit" disabled={saving || !secret.trim()}><KeyRound size={15}/>{saving ? t('正在验证…', 'Checking...') : t('保存并验证', 'Save and verify')}</button>
            </div>
          </form> : issue ? <div className="sites-empty" role="alert">
            {issueText(issue, t)}
            {(issue === 'disabled' || issue === 'configuration') && <button onClick={onMcp}>{t('打开 MCP 设置', 'Open MCP settings')}</button>}
            <button onClick={() => void reload()} disabled={loading}><RotateCw size={14}/>{t('重试', 'Retry')}</button>
          </div> : list?.ok && <>
            {!filtered.length && <div className="sites-empty"><Compass size={24}/>
              <span>{query.trim() ? t('没有匹配的站点', 'No matching sites') : t('还没有站点', 'No sites yet')}</span></div>}
            <ul className="sites-list workbench-list">
              {filtered.map(item => <li key={item.id}>
                <button className="sites-list-entry" data-site-id={item.id} onClick={() => {
                  setDetail(undefined); setSelected(item); setActionIssue(undefined);
                }}>
                  <SiteListIcon key={`${item.state}:${item.liveUrl ?? ''}`} site={item} bridge={bridge}/>
                  <span className="sites-list-name"><strong>{item.name}</strong><small>{item.liveUrl ? new URL(item.liveUrl).host : item.slug || item.id}</small></span>
                  <span className="sites-list-meta"><span data-state={item.state}>{siteState(item, t)}</span><small>{dateLabel(item.updatedAt, language)}</small></span>
                </button>
                {item.liveUrl && item.state === 'published' && <IconButton title={t('在浏览器中打开线上站点', 'Open live site in browser')}
                  onClick={() => void openExternal(item.id)}><ArrowUpRight size={16}/></IconButton>}
              </li>)}
            </ul>
          </>}
      </div>
    </PageLoadingState>}
  </section>;
}
