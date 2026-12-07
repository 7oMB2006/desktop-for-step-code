import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CircleAlert, Folder, KeyRound, PanelLeft, PanelRight, RefreshCw, ShieldCheck } from 'lucide-react';
import { isWebRemoteActivityStatus, type WebRemoteActivityStatus, type WebRemoteCatalog } from '../src/web-remote';
import { BrowserConversation } from '../src/ConversationMessages';
import { Transcript, type SessionView } from './Transcript';
import { Directory } from './Directory';
import { Rail } from './Rail';
import { Inspector, type InspectorTab } from './Inspector';
import { SendComposer } from './SendComposer';
import { TaskActivity } from './TaskActivity';
import 'katex/dist/katex.min.css';
import '../src/style.css';
import '../src/layout.css';
import '../src/appearance.css';
import '../src/theme.css';
import '../src/tool-groups.css';
import './style.css';

type Connection = { phase: 'pair' | 'pending' | 'ready'; csrf: string; browserWorkspace?: 1; canSend?: true; canControl?: true; preview?: true; sample?: string };
type Session = WebRemoteCatalog['sessions'][number];
type Project = WebRemoteCatalog['projects'][number];
type Selection = Session & { proposal?: true };
type Overlay = 'directory' | 'inspector';
const desktopQuery = '(min-width: 1080px)';
const proposalId = (project: Project) => `new:${project.id}`;
const propose = (project: Project): Selection => ({ id: proposalId(project), projectId: project.id, name: '新会话', proposal: true });
const messages: Record<string, string> = {
  forbidden: '请求未通过校验，请重新打开访问地址。',
  'invalid-code': '配对码无效或已过期，请在本机重新生成。',
  'rate-limit': '请求过于频繁，请稍后重试。',
  limit: '配对数量已达上限，请在本机检查。',
  'authorization-changed': '授权范围已变化，请重新配对。',
  unauthorized: '设备未授权或授权已失效。',
  expired: '配对已过期或被本机拒绝。',
  busy: '本机正在处理操作，请稍后刷新。',
};
function App() {
  const [connection, setConnection] = useState<Connection & { generation: number }>();
  const [catalog, setCatalog] = useState<WebRemoteCatalog>();
  const [selected, setSelected] = useState<Selection>();
  const [activity, setActivity] = useState<Map<string, WebRemoteActivityStatus>>();
  const [activityUnavailable, setActivityUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('我的手机');
  const [code, setCode] = useState('');
  const [docked, setDocked] = useState(() => matchMedia(desktopQuery).matches);
  const [leftVisible, setLeftVisible] = useState(true);
  const [rightVisible, setRightVisible] = useState(true);
  const [overlay, setOverlay] = useState<Overlay>();
  const [tab, setTab] = useState<InspectorTab>('tasks');
  const [refreshTranscript, setRefreshTranscript] = useState(0);
  const csrf = useRef('');
  const generation = useRef(0);
  const mounted = useRef(true);
  const identities = useRef(Promise.resolve());
  const operations = useRef(0);
  const catalogRequest = useRef(0);
  const views = useRef(new Map<string, SessionView>());
  const lastSession = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const app = useRef<HTMLElement>(null);
  async function request(path: string, body?: object, signal = AbortSignal.timeout(12000)) {
    const response = await fetch(`/api/${path}`, {
      method: body ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin',
      cache: 'no-store', redirect: 'error', signal,
      ...(body ? { headers: { 'Content-Type': 'application/json', 'X-DFSC-CSRF': csrf.current }, body: JSON.stringify(body) } : {}),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : 'unavailable');
    if (['bootstrap', 'claim'].includes(path) && typeof value.csrf === 'string') csrf.current = value.csrf;
    return value;
  }
  const accept = (value: Connection, version: number) => {
    if (!mounted.current || version !== generation.current) return;
    csrf.current = value.csrf; setConnection({ ...value, generation: version });
  };
  // Cookie-changing requests finish in order, even after an old view is dismissed.
  const identity = <T,>(version: number, work: () => Promise<T>) => {
    const pending = identities.current.then(() => version === generation.current ? work() : undefined);
    identities.current = pending.then(() => {}, () => {});
    return pending;
  };
  const run = async (work: () => Promise<void>, version = generation.current) => {
    if (!mounted.current || version !== generation.current) return;
    setError(''); operations.current++; setBusy(true);
    try { await work(); }
    catch (error) {
      if (mounted.current && version === generation.current) {
        setError(messages[error instanceof Error ? error.message : ''] ?? '无法连接本机。请检查网络，以及 Desktop 中的入口状态。');
      }
    } finally { operations.current--; if (mounted.current) setBusy(operations.current > 0); }
  };
  const loadCatalog = async (version = generation.current, sample?: string) => {
    if (!mounted.current || version !== generation.current) return;
    const read = ++catalogRequest.current;
    let value: WebRemoteCatalog;
    try { value = await request('catalog'); }
    catch (error) {
      if (selected && mounted.current && version === generation.current && error instanceof Error
        && ['unauthorized', 'authorization-changed'].includes(error.message)) {
        void bootstrap(); return;
      }
      throw error;
    }
    if (!mounted.current || version !== generation.current || catalogRequest.current !== read) return;
    const ids = new Set(value.sessions.map(session => session.id));
    const writable = value.projects.filter(project => project.canCreate);
    for (const project of writable) ids.add(proposalId(project));
    for (const id of views.current.keys()) if (!ids.has(id)) views.current.delete(id);
    const proposal = writable.find(project => proposalId(project) === lastSession.current);
    const restored = proposal ? propose(proposal) : value.sessions.find(session => session.id === (lastSession.current ?? sample));
    lastSession.current = restored?.id;
    if (restored && !views.current.has(restored.id)) views.current.set(restored.id, { composer: { draft: '' } });
    setSelected(restored);
    setCatalog(value);
    if (!restored && !matchMedia(desktopQuery).matches) setOverlay('directory');
  };
  const bootstrap = async () => {
    const version = ++generation.current;
    setActivity(undefined); setActivityUnavailable(false);
    setOverlay(undefined); setSelected(undefined); setConnection(undefined); setCatalog(undefined); csrf.current = '';
    await run(async () => {
      const value = await identity(version, () => request('bootstrap'));
      if (!value || !mounted.current || version !== generation.current) return;
      if (value.phase !== 'ready') { views.current.clear(); lastSession.current = undefined; }
      accept(value, version);
    }, version);
  };
  useEffect(() => {
    mounted.current = true;
    void bootstrap();
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => { document.documentElement.dataset.theme = scheme.matches ? 'dark' : 'light'; };
    theme(); scheme.addEventListener('change', theme);
    const conceal = () => { generation.current++; setOverlay(undefined); setSelected(undefined); setActivity(undefined); setActivityUnavailable(false);
      setConnection(undefined); setCatalog(undefined); };
    const offline = () => { conceal(); setError('网络已断开。'); };
    const resume = () => { if (document.visibilityState === 'visible') void bootstrap(); };
    const visibility = () => { if (document.visibilityState === 'hidden') conceal(); else resume(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', visibility);
    return () => { mounted.current = false; generation.current++; scheme.removeEventListener('change', theme);
      window.removeEventListener('offline', offline); window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', visibility); };
  }, []);
  useLayoutEffect(() => {
    const query = matchMedia(desktopQuery);
    const media = () => { setDocked(query.matches); setOverlay(!query.matches && !lastSession.current ? 'directory' : undefined); };
    const viewport = window.visualViewport;
    const resize = () => {
      if (viewport?.scale === 1) app.current?.style.setProperty('--web-viewport-height', `${viewport.height}px`);
      else app.current?.style.removeProperty('--web-viewport-height');
    };
    resize();
    query.addEventListener('change', media);
    viewport?.addEventListener('resize', resize);
    return () => { query.removeEventListener('change', media); viewport?.removeEventListener('resize', resize); };
  }, []);
  useLayoutEffect(() => {
    if (selected) heading.current?.focus({ preventScroll: true });
  }, [selected?.id]);
  useEffect(() => {
    if (connection?.phase !== 'pending' || connection.generation !== generation.current || error) return;
    const version = connection.generation;
    let canceled = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await identity(version, () => request('claim', {}));
        if (!value || canceled || !mounted.current || version !== generation.current) return;
        if (value.phase === 'ready') accept(value, version);
        else timer = setTimeout(() => void poll(), 2500);
      } catch (error) {
        if (!canceled && mounted.current && version === generation.current)
          setError(messages[error instanceof Error ? error.message : ''] ?? '无法连接本机，请重新检查连接。');
      }
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { canceled = true; clearTimeout(timer); };
  }, [connection, error]);
  useEffect(() => {
    if (connection?.phase === 'ready' && connection.generation === generation.current) {
      const version = connection.generation;
      if (!lastSession.current && !connection.preview && !matchMedia(desktopQuery).matches) setOverlay('directory');
      void run(() => loadCatalog(version, connection.preview ? connection.sample : undefined), version);
    }
  }, [connection]);
  const select = (session: Selection) => {
    if (!views.current.has(session.id)) views.current.set(session.id, { composer: { draft: '' } });
    lastSession.current = session.id;
    setOverlay(undefined); setRefreshTranscript(0);
    setSelected(session);
  };
  const showDirectory = docked ? leftVisible : overlay === 'directory';
  const showInspector = docked ? rightVisible : overlay === 'inspector';
  const toggleRail = (rail: Overlay) => {
    if (docked) (rail === 'directory' ? setLeftVisible : setRightVisible)(visible => !visible);
    else setOverlay(previous => previous === rail ? undefined : rail);
  };
  const directoryProps = {
    catalog, selected, activity, activityUnavailable, busy, preview: connection?.preview,
    refresh: () => void run(() => loadCatalog(), generation.current),
    select,
    create: (project: Project) => select(propose(project)),
    disconnect: () => {
      const version = ++generation.current;
      setOverlay(undefined); views.current.clear(); lastSession.current = undefined; setSelected(undefined);
      setConnection(undefined); setCatalog(undefined);
      void run(async () => {
        await identity(version, () => request('disconnect', {}));
        if (mounted.current && version === generation.current) await bootstrap();
      }, version);
    },
  };
  useEffect(() => {
    if (connection?.phase !== 'ready' || connection.generation !== generation.current) return;
    const version = connection.generation;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const current = () => mounted.current && generation.current === version
      && document.visibilityState === 'visible' && !controller.signal.aborted;
    const pollActivity = async () => {
      if (!current()) return;
      try {
        const value = await request('activity', undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]));
        if (!current()) return;
        const next = new Map<string, WebRemoteActivityStatus>();
        for (const session of value.sessions) {
          if (typeof session.id === 'string' && isWebRemoteActivityStatus(session.status)) next.set(session.id, session.status);
        }
        setActivity(next); setActivityUnavailable(false);
      } catch (error) {
        if (!current()) return;
        setActivity(undefined); setActivityUnavailable(true);
        if (error instanceof Error && ['authorization-changed', 'unauthorized'].includes(error.message)) {
          void bootstrap();
          return;
        }
      }
      if (current()) timer = setTimeout(() => void pollActivity(), 6000);
    };
    void pollActivity();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection]);
  const ready = connection?.phase === 'ready';
  const project = catalog?.projects.find(project => project.id === selected?.projectId);
  const selectedActivity = selected && activity?.get(selected.id);
  const authorized = () => void bootstrap();
  return <main ref={app} className="web-app" data-workbench={ready || undefined}>
    {!ready && <header className="web-header"><img src="/StepCode.svg" width="28" height="28" alt=""/><div><strong>Step Code</strong><span>Remote · LAN</span></div>
      <span className="web-mode">配对</span></header>}
    {error && !ready && <div className="web-error" role="alert"><CircleAlert size={18}/><p>{error}</p>
      <button aria-label="重新连接" title="重新连接" disabled={busy} onClick={() => void bootstrap()}><RefreshCw size={18}/></button></div>}
    {!connection && !error && <p className="web-loading" role="status">正在连接本机…</p>}
    {connection?.phase === 'pair' && <section className="web-pair">
      <KeyRound size={26}/><h1>连接你的 Desktop</h1>
      <form onSubmit={event => { event.preventDefault(); const version = generation.current; void run(async () => {
        const value = await identity(version, () => request('pair', { code, name,
          ...(connection.browserWorkspace === 1 ? { browserWorkspace: 1 } : {}) }));
        if (!value || !mounted.current || version !== generation.current) return;
        accept({ phase: value.phase, csrf: csrf.current }, version); setCode('');
      }, version); }}>
        <label>设备名称<input value={name} maxLength={60} autoComplete="off" required onChange={event => setName(event.target.value)}/></label>
        <label>本机配对码<input className="web-code" value={code} maxLength={6} pattern="[0-9]{6}" inputMode="numeric"
          autoComplete="off" required onChange={event => setCode(event.target.value.replace(/\D/gu, ''))}/></label>
        <button className="primary" disabled={busy || code.length !== 6 || !name.trim()}><ShieldCheck size={18}/>申请配对</button>
      </form></section>}
    {connection?.phase === 'pending' && <section className="web-pair" role="status"><ShieldCheck size={26}/><h1>等待本机确认</h1><p>{name}</p></section>}
    {ready && <BrowserConversation.Provider value={true}>
      <div className="web-workbench" data-left={docked && showDirectory} data-right={docked && showInspector}>
        <Rail side="left" open={showDirectory} docked={docked} close={() => toggleRail('directory')} label="会话目录">
          <Directory {...directoryProps} error={error} close={() => toggleRail('directory')}/>
        </Rail>
        <div className="web-conversation">
          <header className="web-reader-header">
            <button type="button" className="icon-button" aria-label="返回会话目录" title="会话目录" aria-expanded={showDirectory}
              aria-haspopup={docked ? undefined : 'dialog'} onClick={() => toggleRail('directory')}><PanelLeft size={19}/></button>
            <div className="web-reader-title">
              <h1 id="web-transcript-title" ref={heading} tabIndex={-1} title={selected?.name}>{selected?.name ?? 'Step Code Remote'}</h1>
              <div className="web-reader-meta">{project && <span title={project.name}>{project.name}</span>}
                {selected && <span aria-live="polite">{activityUnavailable ? <span className="web-task-status">状态暂不可用</span> : <TaskActivity status={selectedActivity}/>}</span>}
                {connection.preview && <span className="web-preview-badge">演示</span>}
              </div>
            </div>
            {selected && !selected.proposal && <button className="icon-button web-refresh-reader" type="button" title="刷新正文" aria-label="刷新正文"
              onClick={() => setRefreshTranscript(value => value + 1)}><RefreshCw size={16}/></button>}
            <button type="button" className="icon-button" aria-expanded={showInspector} aria-label="会话摘要" title="会话摘要"
              aria-haspopup={docked ? undefined : 'dialog'} onClick={() => toggleRail('inspector')}><PanelRight size={19}/></button>
          </header>
          {error && !showDirectory && <p className="web-workspace-error" role="alert">{error}</p>}
          {selected && !selected.proposal
            ? <Transcript key={selected.id} session={selected} view={views.current.get(selected.id)!}
                refresh={refreshTranscript} activity={selectedActivity} activityUnavailable={activityUnavailable}
                sendToken={connection.canSend ? connection.csrf : undefined}
                controlToken={connection.canControl ? connection.csrf : undefined} unauthorized={authorized}/>
            : <section className="web-home" aria-labelledby="web-transcript-title" key={selected?.id ?? 'home'}>
                <div className="web-home-state">
                  {project && selected?.proposal ? <><Folder size={22}/><h2>{project.name}</h2></>
                    : <><img src="/StepCode.svg" width="32" height="32" alt=""/><h2>选择会话</h2></>}
                </div>
                {selected?.proposal && project?.canCreate && connection.canSend && <div className="web-reader-dock composer-wrap">
                  <SendComposer target={{ projectId: project.id }} token={connection.csrf} memory={views.current.get(selected.id)!.composer}
                    unauthorized={authorized} accepted={session => {
                      if (!session || session.projectId !== project.id || lastSession.current !== selected.id) return;
                      catalogRequest.current++;
                      setCatalog(previous => previous ? { ...previous, sessions: [session, ...previous.sessions.filter(item => item.id !== session.id)] } : previous);
                      select(session);
                    }}/>
                </div>}
              </section>}
        </div>
        <Rail side="right" open={showInspector} docked={docked} close={() => toggleRail('inspector')} label="摘要面板">
          <Inspector key={selected?.id ?? 'empty'} tab={tab} setTab={setTab} active={showInspector}
            live={selectedActivity === 'running' || selectedActivity === 'waiting'}
            sessionId={selected?.proposal ? undefined : selected?.id} close={() => toggleRail('inspector')} unauthorized={authorized}/>
        </Rail>
      </div>
    </BrowserConversation.Provider>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
