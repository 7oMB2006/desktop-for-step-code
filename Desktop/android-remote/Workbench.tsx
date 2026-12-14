import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, CircleAlert, Clock3, Folder, Layers3, MessageSquare, PanelLeft, QrCode, RefreshCw, ScanLine, Settings, ShieldCheck, Smartphone, X } from 'lucide-react';
import { AppTooltip } from '../src/AppTooltip';
import { BrowserConversation } from '../src/ConversationMessages';
import { ConversationTurnList, type ConversationTurn } from '../src/ConversationNavigation';
import { changeFavoriteModel, type ModelIdentity } from '../src/model-favorites';
import { isWebRemoteActivityStatus, type WebRemoteActivityStatus, type WebRemoteCatalog, type WebRemoteInspector } from '../src/web-remote';
import { Directory } from '../web-remote/Directory';
import { InspectorView, type InspectorPane, type InspectorTab } from '../web-remote/Inspector';
import { Rail } from '../web-remote/Rail';
import { TaskActivity } from '../web-remote/TaskActivity';
import { Chat } from './Chat';
import { InspectorStatus, type InspectorIntent, type InspectorObservation } from './InspectorStatus';
import { AndroidSettings } from './Settings';
import { AndroidProjectTool, type ProjectTool } from './ProjectTools';
import { blankDraft } from './compose';
import type { AndroidPreferenceControls } from './preferences';
import type { ChatMemory } from './reader';
import { translate, type Connection, type Demonstration, type Project, type RemoteTransport, type Selection, type Session } from './transport';
import 'katex/dist/katex.min.css';
import '../src/style.css';
import '../src/layout.css';
import '../src/appearance.css';
import '../src/model-picker-list.css';
import '../src/speech.css';
import '../src/session-status.css';
import '../src/theme.css';
import '../src/tool-groups.css';
import '../web-remote/style.css';
import './style.css';

type Overlay = 'directory' | 'inspector';
const defaultConnection: Connection = { generation: 0, phase: 'rechecking', language: 'zh' };

function ConnectionPage({ connection, transport }: { connection: Connection; transport: RemoteTransport }) {
  const { phase, notice, host, language } = connection;
  const t = translate(language);
  const pairing = phase === 'pairing' || phase === 'pending';
  const lost = phase === 'offline';
  const scanner = phase === 'scanning';
  const ready = phase === 'pair';
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [phase]);
  const title = ready ? t('连接你的 Desktop', 'Connect to Desktop') : scanner ? t('扫描配对二维码', 'Scan pairing QR')
    : lost ? t('连接暂不可用', 'Connection unavailable') : pairing
      ? phase === 'pending' ? t('等待 Desktop 确认', 'Waiting for Desktop') : t('正在连接 Desktop', 'Connecting to Desktop')
      : t('正在核对访问权限', 'Checking device access');
  const action = (type: 'scan' | 'retry' | 'cancel' | 'disconnect') =>
    void transport.request(type, undefined).catch(() => setFailed(true));
  return <div className="android-connection">
    <header className="android-connection-bar">
      <img src="/StepCode.svg" alt="" width="26" height="26"/>
      <strong>Step Code</strong><small>Remote</small>
      {(pairing || scanner || lost) && <button type="button" className="icon-button"
        aria-label={lost ? t('断开此设备', 'Disconnect device') : t('取消配对', 'Cancel pairing')}
        onClick={() => action(lost ? 'disconnect' : 'cancel')}><X size={18}/></button>}
    </header>
    <section className="android-connection-content">
      <div className="android-connection-icon">
        {ready ? <Smartphone size={24}/> : scanner ? <ScanLine size={24}/> : lost ? <CircleAlert size={24}/> : <ShieldCheck size={24}/>}
      </div>
      <h2>{title}</h2>
      {host && <span className="android-connection-host">{host}</span>}
      {ready && <p>{t('打开 Desktop 的远程访问，扫描 Android 配对码。', 'Open Remote Access in Desktop and scan the Android pairing code.')}</p>}
      {phase === 'pending' && <p role="status">{t('请在电脑上确认连接此设备。', 'Confirm the device connection on the computer.')}</p>}
      {(notice || failed) && <p className="android-connection-notice" role="status">{notice || t('当前操作不可用，请重试。', 'This action is unavailable. Try again.')}</p>}
      {ready && <button type="button" className="primary" onClick={() => action('scan')}>
        <QrCode size={17}/>{t('扫码连接', 'Scan to connect')}</button>}
      {lost && <button type="button" onClick={() => action('retry')}><RefreshCw size={16}/>{t('重新连接', 'Reconnect')}</button>}
    </section>
    <footer className="android-connection-footer"><i/>{t('局域网连接', 'Local network')}</footer>
  </div>;
}

export function AndroidRemote({ transport, prefs, demo }: { transport: RemoteTransport; prefs: AndroidPreferenceControls; demo?: Demonstration }) {
  const [connection, setConnection] = useState(defaultConnection);
  const [docked, setDocked] = useState(false);
  const bounds = useRef<HTMLElement>(null);
  const language = prefs.value.language === 'system' ? connection.language : prefs.value.language;
  const localized = useMemo(() => connection.language === language ? connection : { ...connection, language }, [connection, language]);
  useEffect(() => transport.subscribe(setConnection), [transport]);
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  }, [language]);
  useLayoutEffect(() => {
    const frame = bounds.current;
    if (!frame) return;
    const measure = () => {
      const { left, top, width, height } = frame.getBoundingClientRect();
      frame.style.setProperty('--android-frame-left', `${left}px`);
      frame.style.setProperty('--android-frame-top', `${top}px`);
      frame.style.setProperty('--android-frame-width', `${width}px`);
      frame.style.setProperty('--android-frame-height', `${height}px`);
      setDocked(width >= 1080);
    };
    const viewport = window.visualViewport;
    const resize = () => {
      if (!demo && viewport?.scale === 1) frame.style.setProperty('--android-live-height', `${viewport.height}px`);
      measure();
    };
    resize();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    return () => { observer.disconnect(); window.removeEventListener('resize', resize); viewport?.removeEventListener('resize', resize); };
  }, [demo]);
  useLayoutEffect(() => {
    if (connection.presentation !== undefined) transport.presented?.(connection.presentation);
  }, [connection.presentation, transport]);
  return <main ref={bounds} className={`android-preview-phone${demo ? '' : ' android-native-frame'}`}
    aria-label={language === 'zh' ? 'Android 远程工作台' : 'Android remote workspace'}>
    <BrowserConversation.Provider value={true}>
      <Workspace key={connection.generation} connection={localized} transport={transport} prefs={prefs} demo={demo} bounds={bounds} docked={docked}/>
    </BrowserConversation.Provider>
    <AppTooltip/>
  </main>;
}

function Workspace({ connection, transport, prefs, demo, bounds, docked }: {
  connection: Connection; transport: RemoteTransport; prefs: AndroidPreferenceControls; demo?: Demonstration;
  bounds: React.RefObject<HTMLElement | null>; docked: boolean;
}) {
  const { language } = connection;
  const t = translate(language);
  const ready = connection.phase === 'ready';
  const [catalog, setCatalog] = useState<WebRemoteCatalog>();
  const [selected, setSelected] = useState<Selection>();
  const [overlay, setOverlay] = useState<Overlay>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tool, setTool] = useState<ProjectTool>();
  const toolBack = useRef<(() => boolean) | undefined>(undefined);
  const toolButtons = useRef<Partial<Record<ProjectTool, HTMLButtonElement | null>>>({});
  const [leftVisible, setLeftVisible] = useState(true);
  const [rightVisible, setRightVisible] = useState(true);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const [activity, setActivity] = useState<ReadonlyMap<string, WebRemoteActivityStatus>>();
  const [activityUnavailable, setActivityUnavailable] = useState(false);
  const [tab, setTab] = useState<InspectorPane>('status');
  const [observation, setObservation] = useState<InspectorObservation>();
  const [inspectorIntent, setInspectorIntent] = useState<{ sessionId: string; action: InspectorIntent }>();
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [jump, setJump] = useState<{ index: number }>();
  const [favoriteModels, setFavoriteModels] = useState<ModelIdentity[]>([]);
  const memory = useRef(new Map<string, ChatMemory>());
  const heading = useRef<HTMLHeadingElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const alive = useRef(false);
  const selectedRef = useRef<Selection | undefined>(undefined);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const catalogRead = useRef(false);
  const activityRead = useRef(false);
  const didOpen = useRef(false);
  const focusSelection = useRef(false);
  const disconnect = useRef<HTMLDialogElement>(null);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const inspectorButton = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLDialogElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const edges = useRef<{ side: Overlay; x: number; y: number } | undefined>(undefined);
  const id = useId();
  const directoryLabel = t('会话目录', 'Chat directory');
  const inspectorLabel = t('会话摘要', 'Chat summary');
  const settingsLabel = t('设置', 'Settings');
  const project = catalog?.projects.find(entry => entry.id === selected?.projectId);
  const projectLabel = project?.independent ? t('独立会话', 'Independent chats') : project?.name;
  const status = selected && activity?.get(selected.id);
  const newChat = t('新会话', 'New chat');
  const activeName = selected?.proposal ? newChat : selected?.name;
  const showDirectory = docked ? leftVisible : overlay === 'directory';
  const showInspector = !tool && (docked ? rightVisible : overlay === 'inspector');
  const closeTool = useCallback(() => {
    setTool(undefined);
    requestAnimationFrame(() => {
      const button = tool && docked && leftVisible ? toolButtons.current[tool] : disconnectButton.current;
      button?.focus({ preventScroll: true });
    });
  }, [tool, docked, leftVisible]);
  const registerToolBack = useCallback((handler?: () => boolean) => { toolBack.current = handler; }, []);
  const navigateToolBack = useCallback(() => {
    const trigger = bounds.current?.querySelector<HTMLButtonElement>('.android-project-tool button[aria-haspopup="menu"][aria-expanded=true][aria-controls]');
    const menuId = trigger?.getAttribute('aria-controls');
    const menu = menuId ? document.getElementById(menuId) : null;
    if (menu?.matches(':popover-open')) {
      menu.hidePopover();
      trigger?.focus({ preventScroll: true });
      return;
    }
    if (!toolBack.current?.()) closeTool();
  }, [bounds, closeTool]);
  useEffect(() => {
    if (!tool) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || overlay || settingsOpen) return;
      event.preventDefault(); navigateToolBack();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [tool, overlay, settingsOpen, navigateToolBack]);
  const closeRail = useCallback((side: Overlay, restoreFocus = true) => {
    if (docked) {
      (side === 'directory' ? setLeftVisible : setRightVisible)(false);
    } else setOverlay(value => value === side ? undefined : value);
    if (restoreFocus) requestAnimationFrame(() =>
      (side === 'directory' ? disconnectButton : inspectorButton).current?.focus({ preventScroll: true }));
  }, [docked]);
  const toggleRail = (side: Overlay) => {
    if (docked) (side === 'directory' ? setLeftVisible : setRightVisible)(visible => !visible);
    else setOverlay(value => value === side ? undefined : side);
  };
  const openDirectory = () => { if (docked) setLeftVisible(true); else setOverlay('directory'); };

  const select = (value?: Selection) => {
    selectedRef.current = value;
    setSelected(value); setObservation(undefined); setInspectorIntent(undefined); setJump(undefined); setOverlay(undefined);
  };
  const selectFromTool = (session: Session) => {
    if (!catalog?.projects.some(project => project.id === session.projectId)) return;
    if (selected?.id === session.id) requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    else focusSelection.current = true;
    setTool(undefined);
    select(session);
  };
  const observe = useCallback((next: InspectorObservation) => {
    if (selectedRef.current?.id === next.sessionId)
      setObservation(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, []);
  const refresh = async () => {
    if (!readyRef.current || catalogRead.current) return;
    const version = ++revision.current;
    catalogRead.current = true; setPending(true); setFailure(false);
    try {
      const value = await transport.request('catalog', undefined);
      if (!alive.current || !readyRef.current || version !== revision.current) return;
      const visible = new Set(value.sessions.map(session => session.id));
      for (const entry of value.projects) if (entry.canCreate) visible.add(`new:${entry.id}`);
      for (const key of memory.current.keys()) if (!visible.has(key)) memory.current.delete(key);
      const current = selectedRef.current;
      const preferred = !current && !didOpen.current ? demo?.initialChat : undefined;
      const initialProject = value.projects.find(entry => `new:${entry.id}` === preferred && entry.canCreate);
      const next = current?.proposal && visible.has(current.id) ? current
        : initialProject ? { id: `new:${initialProject.id}`, projectId: initialProject.id, name: newChat, proposal: true as const }
          : value.sessions.find(item => item.id === (current?.id ?? preferred));
      if (current?.id !== next?.id) select(next);
      else if (next && (next.name !== current?.name || next.projectId !== current?.projectId)) {
        selectedRef.current = next;
        setSelected(next);
      }
      if (!didOpen.current && !next) setOverlay('directory');
      didOpen.current = true;
      setCatalog(value);
    } catch {
      if (alive.current && readyRef.current && version === revision.current) setFailure(true);
    } finally {
      if (version === revision.current) {
        catalogRead.current = false;
        if (alive.current) setPending(false);
      }
    }
  };
  const refreshActivity = useCallback(async () => {
    if (!readyRef.current || activityRead.current) return;
    activityRead.current = true;
    try {
      const result = await transport.request('activity', undefined);
      if (!alive.current || !readyRef.current) return;
      setActivity(new Map(result.sessions.flatMap(({ id, status }) => isWebRemoteActivityStatus(status) ? [[id, status] as const] : [])));
      setActivityUnavailable(false);
    } catch { if (alive.current && readyRef.current) setActivityUnavailable(true); }
    finally { activityRead.current = false; }
  }, [transport]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!ready) {
      setOverlay(undefined); setSettingsOpen(false); setTool(undefined); setActivity(undefined);
      catalogRead.current = false; revision.current++;
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const poll = async () => {
      await refreshActivity();
      if (active) timer = setTimeout(() => void poll(), 4500);
    };
    void refresh().then(() => { if (active) void poll(); });
    return () => { active = false; clearTimeout(timer); };
  }, [ready, transport, refreshActivity]);
  useLayoutEffect(() => {
    if (focusSelection.current && selected?.id) heading.current?.focus({ preventScroll: true });
    focusSelection.current = false;
  }, [selected?.id]);
  useEffect(() => { if (docked) setOverlay(undefined); }, [docked]);
  useEffect(() => transport.back?.(() => {
    const image = bounds.current?.querySelector<HTMLDialogElement>('.android-image-dialog[open]');
    if (image) { image.close(); return true; }
    const cancelRisk = bounds.current?.querySelector<HTMLButtonElement>('.android-preview-risk[open] [data-cancel-risk]');
    if (cancelRisk) { cancelRisk.click(); return true; }
    if (disconnect.current?.open) { disconnect.current.close(); return true; }
    const preference = settings.current?.querySelector<HTMLElement>('.app-menu:popover-open');
    if (preference) { preference.hidePopover(); return true; }
    if (settings.current?.open) { setSettingsOpen(false); return true; }
    if (overlay) { closeRail(overlay); return true; }
    if (tool) { navigateToolBack(); return true; }
    const popover = document.querySelector<HTMLElement>('.quote-popover:popover-open, .queue-popover:popover-open, .live-turn-popover:popover-open, .launch-status-panel:popover-open, .annotation-footnote-panel:popover-open');
    if (popover) { popover.hidePopover(); return true; }
    const expanded = bounds.current?.querySelector<HTMLButtonElement>('.permission-trigger[aria-expanded=true], .model-effort-trigger[aria-expanded=true]');
    if (expanded) { expanded.click(); expanded.focus(); return true; }
    if (ready && selected && !docked) { setOverlay('directory'); return true; }
    return false;
  }), [transport, overlay, ready, selected, bounds, docked, closeRail, tool, navigateToolBack]);

  const demoModels = useMemo(() => demo ? { choices: demo.models, favorites: favoriteModels,
    current: demo.models[0],
    onFavorite: async (model: Demonstration['models'][number], favorite: boolean) =>
      setFavoriteModels(value => changeFavoriteModel(value, { ...model, favorite })),
  } : undefined, [demo, favoriteModels]);
  const created = (session: Session, proposalId: string) => {
    if (!alive.current) return;
    setCatalog(previous => previous ? { ...previous, sessions: [session, ...previous.sessions.filter(row => row.id !== session.id)] } : previous);
    if (selectedRef.current?.id === proposalId) select(session);
  };
  if (!ready) return <ConnectionPage connection={connection} transport={transport}/>;
  const demoContext = demo?.context?.sessionId === selected?.id ? demo?.context : undefined;
  let current = selected && memory.current.get(selected.id);
  if (selected && !current) {
    current = { draft: { ...blankDraft(), quotes: demoContext?.quotes ?? [] }, reading: demoContext?.reading, used: new Set() };
    memory.current.set(selected.id, current);
  }
  const readable = selected && !selected.proposal ? selected.id : undefined;
  const error = failure ? t('暂时无法读取目录', 'Could not load the directory') : undefined;
  return <div className="android-workspace web-workbench" data-docked={docked}
    data-left={docked && showDirectory} data-right={docked && rightVisible} onTouchStart={event => {
    const point = event.touches[0];
    const box = bounds.current?.getBoundingClientRect();
    if (!point || !box || docked || overlay || tool || event.touches.length !== 1 || (event.target as Element).closest('button, input, textarea, [contenteditable], pre, table')) return;
    const offset = point.clientX - box.left;
    if (offset < 27 || offset > box.width - 27) edges.current = {
      side: offset < 27 ? 'directory' : 'inspector', x: point.clientX, y: point.clientY,
    };
  }} onTouchCancel={() => { edges.current = undefined; }} onTouchEnd={event => {
    const start = edges.current;
    const point = event.changedTouches[0];
    edges.current = undefined;
    if (!start || !point || Math.abs(point.clientY - start.y) > 45 || getSelection()?.toString()) return;
    if ((point.clientX - start.x) * (start.side === 'directory' ? 1 : -1) > 65) setOverlay(start.side);
  }}>
    <div className="android-conversation web-conversation" inert={!!tool} aria-hidden={tool ? true : undefined} data-obscured={!!tool}>
    <header className="android-preview-chat-header">
      <button ref={disconnectButton} type="button" className="icon-button" aria-label={directoryLabel} data-tooltip={directoryLabel}
        aria-controls={`${id}-directory`} aria-haspopup={docked ? undefined : 'dialog'} aria-expanded={showDirectory}
        onClick={event => { event.currentTarget.focus({ preventScroll: true }); toggleRail('directory'); }}><PanelLeft size={20}/></button>
      <div className="android-preview-chat-title">
        <h2 ref={heading} tabIndex={-1} title={activeName}>{activeName ?? 'Step Code Remote'}</h2>
        <small>{project && <>{project.independent ? <MessageSquare size={12}/> : <Folder size={12}/>}
          <span title={projectLabel}>{projectLabel}</span></>}
          <TaskActivity status={status} language={language}/>
          {!connection.canSend && <span className="android-read-only">{t('只读', 'Read only')}</span>}</small>
      </div>
      <button ref={inspectorButton} type="button" className="icon-button" aria-label={inspectorLabel} data-tooltip={inspectorLabel}
        aria-controls={`${id}-inspector`} aria-haspopup={docked ? undefined : 'dialog'} aria-expanded={showInspector}
        onClick={event => { event.currentTarget.focus({ preventScroll: true }); toggleRail('inspector'); }}><Layers3 size={20}/></button>
    </header>
    {selected && current ? <Chat key={selected.id} connection={connection} selection={selected} transport={transport} memory={current}
      bounds={bounds} reader={reader} activity={status} demoModels={demoModels} demoContext={demoContext} navigation={jump} onTurns={setTurns}
      onInspectorObservation={observe} inspectorIntent={inspectorIntent?.sessionId === selected.id ? inspectorIntent.action : undefined}
      onCreated={created} onActivity={() => void refreshActivity()}/>
      : <div className="android-preview-empty">
        <img src="/StepCode.svg" alt="" width="36" height="36"/>
        <strong>{pending ? t('正在读取会话…', 'Loading chats…') : error ?? t('选择会话', 'Choose a chat')}</strong>
        {!pending && <button type="button" onClick={openDirectory}><PanelLeft size={16}/>{directoryLabel}</button>}
      </div>}
    </div>
    <Rail id={`${id}-directory`} side="left" open={showDirectory} docked={docked} close={() => closeRail('directory')} label={directoryLabel}>
      <Directory catalog={catalog} selected={selected} activity={activity} activityUnavailable={activityUnavailable} busy={pending}
        preview={demo ? true : undefined} error={error} select={selectFromTool}
        create={(entry: Project) => {
          if (connection.canSend && entry.canCreate) {
            focusSelection.current = selected?.id !== `new:${entry.id}`;
            setTool(undefined);
            select({ id: `new:${entry.id}`, name: newChat, projectId: entry.id, proposal: true });
          }
        }} refresh={() => void refresh()}
        utilities={connection.projectTools && <nav className="android-directory-tools" aria-label={t('项目工具', 'Project tools')}>
          {([
            ['schedules', Clock3, t('定时任务', 'Schedules')],
            ['usage', BarChart3, t('用量', 'Usage')],
          ] as const).map(([name, Icon, label]) => <button key={name} type="button"
            ref={button => { toolButtons.current[name] = button; }} aria-current={tool === name ? 'page' : undefined}
            onClick={() => {
              if (tool === name) { closeTool(); return; }
              setOverlay(undefined); setTool(name);
            }}><Icon size={16} aria-hidden="true"/><span>{label}</span></button>)}
        </nav>}
        footerAction={<button ref={settingsButton} type="button" className="icon-button" aria-label={settingsLabel}
          data-tooltip={settingsLabel} aria-haspopup="dialog" aria-controls={`${id}-settings`}
          onClick={() => setSettingsOpen(true)}><Settings size={17}/></button>}
        disconnect={() => {
          setOverlay(undefined);
          requestAnimationFrame(() => disconnect.current?.showModal());
        }} close={() => closeRail('directory')} language={language}/>
    </Rail>
    {tool && connection.projectTools && <AndroidProjectTool key={tool} tool={tool} projects={catalog?.projects.filter(item => !item.independent) ?? []}
      preferred={project?.id} transport={transport} language={language} canSchedule={!!connection.canSchedule} close={closeTool}
      registerBack={registerToolBack} openChat={selectFromTool}/>}
    <Rail id={`${id}-inspector`} side="right" open={showInspector} docked={docked} close={() => closeRail('inspector')} label={inspectorLabel}>
      <Summary key={readable ?? 'empty'} transport={transport} sessionId={readable} language={language}
        available={Boolean(connection.workbench)} tab={tab} setTab={setTab}
        active={showInspector} close={() => closeRail('inspector')}
        refreshStatus={readable ? () => setInspectorIntent({ sessionId: readable, action: { type: 'refresh' } }) : undefined}
        supplementary={{
          status: <InspectorStatus connection={connection} sessionId={readable} proposal={selected?.proposal}
            observation={observation?.sessionId === readable ? observation : undefined} activity={activityUnavailable ? undefined : status}
            onDecision={decisionId => {
              if (!readable) return;
              if (!docked) closeRail('inspector', false);
              setInspectorIntent({ sessionId: readable, action: { type: 'decision', id: decisionId } });
            }}/>,
          navigation: <ConversationTurnList turns={turns} language={language} onSelect={index => {
            if (!docked) closeRail('inspector', false);
            requestAnimationFrame(() => setJump({ index }));
          }}/>,
        }}/>
    </Rail>
    <AndroidSettings id={`${id}-settings`} dialog={settings} open={settingsOpen} close={() => setSettingsOpen(false)} connection={connection} prefs={prefs}
      onDisconnect={() => disconnect.current?.showModal()} onClose={() => {
        if (!settings.current?.open) (showDirectory ? settingsButton : disconnectButton).current?.focus({ preventScroll: true });
      }}/>
    <dialog ref={disconnect} className="small-dialog android-preview-risk" aria-labelledby={`${id}-disconnect`}
      onClose={() => { if (!settings.current?.open) disconnectButton.current?.focus({ preventScroll: true }); }}>
      <h2 id={`${id}-disconnect`}>{t('断开此设备？', 'Disconnect this device?')}</h2>
      <p>{t('断开后需要重新扫码才能访问。', 'You will need to scan a new code to reconnect.')}</p>
      <div className="android-dialog-actions">
        <button type="button" autoFocus onClick={() => disconnect.current?.close()}>{t('取消', 'Cancel')}</button>
        <button type="button" onClick={() => { disconnect.current?.close(); void transport.request('disconnect', undefined).catch(() => {}); }}>
          {t('断开', 'Disconnect')}</button>
      </div>
    </dialog>
  </div>;
}

function Summary({ transport, sessionId, language, available, active, tab, setTab, close, refreshStatus, supplementary }: {
  transport: RemoteTransport; sessionId?: string; language: Connection['language']; available: boolean; active: boolean;
  tab: InspectorPane; setTab(value: InspectorPane): void; close(): void; refreshStatus?(): void;
  supplementary: NonNullable<React.ComponentProps<typeof InspectorView>['supplementary']>;
}) {
  const [data, setData] = useState<Partial<WebRemoteInspector>>({});
  const [problem, setProblem] = useState<InspectorTab>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active || !sessionId || !available || tab !== 'tasks' && tab !== 'changes') return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const value = await transport.request(tab, { sessionId });
        if (!alive) return;
        setData(previous => JSON.stringify(previous[tab]) === JSON.stringify(value) ? previous : { ...previous, [tab]: value });
        setProblem(undefined);
      } catch { if (alive) setProblem(tab); }
      if (alive) timer = setTimeout(() => void read(), 4500);
    };
    void read();
    return () => { alive = false; clearTimeout(timer); };
  }, [active, sessionId, tab, refresh, available, transport]);
  return <InspectorView sessionId={sessionId} language={language} tab={tab} setTab={setTab} active={active} close={close}
    data={available ? data : { tasks: null, changes: null }} supplementary={supplementary}
    problem={problem} refresh={!available || tab === 'navigation' ? undefined : tab === 'status'
      ? refreshStatus : () => setRefresh(value => value + 1)}/>;
}
