import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Bot, Check, FileDiff, ListTodo, ListTree, Network, RefreshCw, ScanLine, X } from 'lucide-react';
import { DisclosureChevron } from '../src/DisclosureChevron';
import { TaskHistory, TaskRow } from '../src/SummaryBoard';
import { playCompletionSound } from '../src/completion-sound';
import { TaskProgress } from '../src/TaskProgress';
import { FilePreview } from '../src/TurnChanges';
import { DiffCount } from '../src/DiffCount';
import type { WebRemoteAgentGroup, WebRemoteInspector, WebRemoteTasks } from '../src/web-remote';

export type InspectorTab = keyof WebRemoteInspector;
type SupplementaryTab = 'status' | 'navigation';
export type InspectorPane = InspectorTab | SupplementaryTab;
const tabs = [
  { id: 'tasks', label: { zh: '任务清单', en: 'Tasks' }, Icon: ListTodo },
  { id: 'changes', label: { zh: '本轮变更', en: 'Turn changes' }, Icon: FileDiff },
] as const;
const statusTab = { id: 'status', label: { zh: '会话状态', en: 'Session status' }, Icon: ScanLine } as const;
const navigationTab = { id: 'navigation', label: { zh: '会话导航', en: 'Turns' }, Icon: ListTree } as const;
const compactLabels = {
  tasks: { zh: '清单', en: 'Tasks' }, changes: { zh: '变更', en: 'Edits' },
  status: { zh: '状态', en: 'Status' }, navigation: { zh: '导航', en: 'Turns' },
} as const;

const agentStatusLabels = {
  running: { zh: '进行中', en: 'Running' }, queued: { zh: '待执行', en: 'Queued' },
  completed: { zh: '完成', en: 'Completed' }, failed: { zh: '失败', en: 'Failed' },
  aborted: { zh: '停止', en: 'Stopped' }, skipped: { zh: '跳过', en: 'Skipped' },
  cached: { zh: '缓存复用', en: 'Cached' }, unknown: { zh: '未知', en: 'Unknown' },
} as const;
const agentStatuses = Object.keys(agentStatusLabels) as Array<keyof typeof agentStatusLabels>;

function AgentActivity({ groups, language }: { groups: WebRemoteAgentGroup[]; language: 'zh' | 'en' }) {
  const zh = language === 'zh';
  return <section className="sb-agents web-agent-activity" aria-label={zh ? '代理活动' : 'Agent activity'}>
    <div className="sb-section-heading"><h4>{zh ? '代理活动' : 'Agent activity'}</h4></div>
    {!groups.length && <p className="sb-state">{zh ? '本轮暂无代理记录' : 'No agent records for this turn'}</p>}
    <ul>{groups.map(({ kind, counts }) => {
      const Icon = kind === 'subagent' ? Bot : Network;
      return <li key={kind}><Icon size={15} aria-hidden="true"/><div>
        <strong>{kind === 'subagent' ? (zh ? '子代理' : 'Subagents') : (zh ? '工作流成员' : 'Workflow agents')}</strong>
        <span>{agentStatuses.filter(status => counts[status]).map(status => (
          <span key={status} data-status={status}>{agentStatusLabels[status][language]} <b>{counts[status]}</b></span>
        ))}</span>
      </div></li>;
    })}</ul>
  </section>;
}

function Tasks({ data, sessionId, active, language }: { data: WebRemoteTasks; sessionId: string; active: boolean; language: 'zh' | 'en' }) {
  const [showCompleted, setShowCompleted] = useState(false);
  const previous = useRef<WebRemoteTasks['outcome'] | undefined>(undefined);
  const doneId = useId();
  useEffect(() => {
    if (!active || document.hidden) { previous.current = undefined; return; }
    const animate = previous.current === 'running' && data.outcome === 'completed' && !data.truncated;
    previous.current = data.outcome;
    if (animate) playCompletionSound({ runtimeId: sessionId, sessionId }, false);
  }, [data, sessionId, active]);
  const done = data.tasks.filter(task => task.status === 'completed');
  const pending = data.tasks.filter(task => task.status !== 'completed');
  const zh = language === 'zh';
  return <div className="sb-content web-task-view">
    <section className="sb-steps">
      <div className="sb-section-heading"><h4>{zh ? '推进清单' : 'Checklist'}</h4>{!!data.tasks.length && <span className="sb-step-count">
        <strong>{done.length}</strong> / {data.tasks.length}{data.truncated ? '+' : ''}</span>}</div>
      {!!data.history.length && <TaskHistory plans={data.history} partial={!!data.tasks.length} language={language}/>}
      {data.plan && <p className="sb-plan-title">{data.plan}</p>}
      {data.truncated && <p className="sb-state">{zh ? '仅显示部分任务记录。' : 'Only some tasks are shown.'}</p>}
      {!data.tasks.length && <p className="sb-state">{zh ? '本轮暂无任务清单' : 'No tasks for this turn'}</p>}
      {!!done.length && <button type="button" className="sb-completed-trigger" aria-expanded={showCompleted}
        aria-controls={doneId} onClick={() => setShowCompleted(value => !value)}>
        <Check size={14}/><span>{zh ? `已完成 ${done.length} 项` : `${done.length} completed`}</span>
        <span className={`sb-fold-icon${showCompleted ? ' is-open' : ''}`}><DisclosureChevron/></span>
      </button>}
      <div id={doneId} className={`sb-disclosure${showCompleted ? ' is-open' : ''}`} aria-hidden={!showCompleted} inert={!showCompleted}>
        <div><ol>{done.map(task => <TaskRow key={task.id} task={task} language={language} visible animateEntrance={false}/>)}</ol></div>
      </div>
      <ol>{pending.map(task => <TaskRow key={task.id} task={task} language={language} visible animateEntrance={false}/>)}</ol>
      {!data.truncated && !!data.tasks.length && <TaskProgress runtimeId={sessionId} sessionId={sessionId}
        completed={done.length} total={data.tasks.length} busy={data.outcome !== 'completed'} language={language}/>}
    </section>
    {data.agents && <AgentActivity groups={data.agents} language={language}/>}
  </div>;
}

function Changes({ data, language }: { data: NonNullable<WebRemoteInspector['changes']>; language: 'zh' | 'en' }) {
  const [file, setFile] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const zh = language === 'zh';
  return <section className="turn-changes web-changes">
    <header className="turn-changes-header">
      <h3>{zh ? '本轮记录' : 'Turn record'}</h3><span>{zh ? `${data.files.length} 个文件` : `${data.files.length} ${data.files.length === 1 ? 'file' : 'files'}`}</span>
      <div className="turn-change-totals"><DiffCount kind="added" value={data.added}/><DiffCount kind="removed" value={data.removed}/></div>
    </header>
    <div className="turn-changes-provenance">{zh ? '工具记录 · 非仓库净变更' : 'Tool edits · Not a repository diff'}
      {data.incomplete && <span>{zh ? '部分记录' : 'Partial record'}</span>}</div>
    {!data.files.length && <p className="web-empty">{zh ? '本轮没有可展示的变更' : 'No changes for this turn'}</p>}
    {copyError && <p className="web-reader-status" role="status">{zh ? '无法访问浏览器剪贴板。' : 'Clipboard unavailable.'}</p>}
    {data.files.map((entry, index) => {
      const selected = file === entry.path;
      const slash = entry.path.lastIndexOf('/');
      return <div key={entry.path} className="turn-change-file">
        <button className="turn-change-row" type="button" aria-expanded={selected}
          aria-label={zh ? `预览变更 ${entry.path}` : `Preview changes to ${entry.path}`} onClick={() => setFile(selected ? undefined : entry.path)}>
          <span className="turn-file-order">{String(index + 1).padStart(2, '0')}</span>
          <span className="turn-file-name" title={entry.path}><b>{entry.path.slice(slash + 1)}</b>
            <small>{slash < 0 ? './' : entry.path.slice(0, slash + 1)}</small></span>
          <span className="turn-file-stats"><DiffCount kind="added" value={entry.added}/><DiffCount kind="removed" value={entry.removed}/></span>
        </button>
        {selected && <FilePreview file={entry} language={language} onError={() => setCopyError(true)}
          copyText={async text => navigator.clipboard.writeText(text)}/>}
      </div>;
    })}
  </section>;
}

export function Inspector({ sessionId, tab, setTab, active, live, close, unauthorized }: {
  sessionId?: string; tab: InspectorTab; setTab(tab: InspectorTab): void;
  active: boolean; live: boolean; close(): void; unauthorized(): void;
}) {
  const [data, setData] = useState<Partial<WebRemoteInspector>>({});
  const [problem, setProblem] = useState<InspectorTab>();
  const [refresh, setRefresh] = useState(0);
  const onUnauthorized = useRef(unauthorized);
  onUnauthorized.current = unauthorized;
  useEffect(() => {
    if (!active || !sessionId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      let again = live || tab === 'tasks';
      try {
        const response = await fetch(`/api/transcript/${sessionId}/${tab}`, { cache: 'no-store', redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]) });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onUnauthorized.current(); return; }
        if (!response.ok) throw new Error('unavailable');
        const value: WebRemoteInspector[typeof tab] = await response.json();
        if (controller.signal.aborted) return;
        setData(previous => JSON.stringify(previous[tab]) === JSON.stringify(value) ? previous : { ...previous, [tab]: value });
        setProblem(previous => previous === tab ? undefined : previous);
        if (value === null && !live) again = false;
      } catch {
        if (!controller.signal.aborted) {
          setData(previous => ({ ...previous, [tab]: undefined }));
          setProblem(tab);
        }
      }
      if (again && !controller.signal.aborted) timer = setTimeout(() => void read(), 5000);
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, sessionId, tab, refresh, live]);

  return <InspectorView sessionId={sessionId} tab={tab} setTab={value => {
    if (value === 'tasks' || value === 'changes') setTab(value);
  }} active={active} close={close}
    data={data} problem={problem} refresh={() => setRefresh(value => value + 1)}/>;
}

export function InspectorView({ sessionId, tab, setTab, active, close, data, problem, refresh, language = 'zh', supplementary }: {
  sessionId?: string; tab: InspectorPane; setTab(tab: InspectorPane): void; active: boolean; close(): void;
  data: Partial<WebRemoteInspector>; problem?: InspectorTab; refresh?(): void; language?: 'zh' | 'en';
  supplementary?: Partial<Record<SupplementaryTab, ReactNode>>;
}) {
  const id = useId();
  const zh = language === 'zh';
  const refreshLabel = zh ? '刷新摘要' : 'Refresh summary';
  const closeLabel = zh ? '关闭摘要' : 'Close summary';
  const allTabs = [...(supplementary?.status ? [statusTab] : []), ...tabs, ...(supplementary?.navigation ? [navigationTab] : [])];
  return <section className="web-inspector" aria-label={zh ? '会话摘要' : 'Chat summary'}>
    <header className="web-section-heading"><h2>{zh ? '摘要' : 'Summary'}</h2>
      {refresh && <button className="icon-button" type="button" aria-label={refreshLabel} title={refreshLabel} disabled={!sessionId}
        onClick={refresh}><RefreshCw size={16}/></button>}
      <button className="icon-button" type="button" aria-label={closeLabel} title={closeLabel} onClick={close}><X size={18}/></button>
    </header>
    <div className="web-inspector-tabs" role="tablist" aria-label={zh ? '摘要视图' : 'Summary views'} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = allTabs.findIndex(item => item.id === tab);
      const next = allTabs[event.key === 'Home' ? 0 : event.key === 'End' ? allTabs.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + allTabs.length) % allTabs.length].id;
      setTab(next); document.getElementById(`${id}-${next}`)?.focus({ preventScroll: true });
    }}>{allTabs.map(({ id: value, label, Icon }) => <button type="button" key={value} id={`${id}-${value}`} role="tab"
      aria-selected={tab === value} aria-controls={`${id}-panel-${value}`} tabIndex={tab === value ? 0 : -1}
      aria-label={supplementary ? label[language] : undefined} onClick={() => setTab(value)}>
      <Icon size={15}/>{(supplementary ? compactLabels[value] : label)[language]}</button>)}</div>
    {tabs.map(({ id: value, label }) => <div key={value} role="tabpanel" id={`${id}-panel-${value}`} aria-labelledby={`${id}-${value}`}
      className="web-inspector-body" hidden={tab !== value} tabIndex={tab === value ? 0 : -1}>
      {!sessionId ? <p className="web-empty">{zh ? '请选择会话' : 'Choose a chat'}</p>
        : problem === value ? <p className="web-empty" role="status">{zh ? `暂时无法读取${value === 'tasks' ? '任务清单' : '变更记录'}。`
          : `Could not load ${label.en.toLowerCase()}.`}</p>
          : data[value] === undefined ? <p className="web-empty" role="status">{zh ? '读取中…' : 'Loading…'}</p>
            : data[value] === null ? <p className="web-empty">{value === 'tasks'
              ? (zh ? '此会话未在本机打开，暂无任务快照。' : 'No task snapshot. This chat is not open on the computer.')
              : (zh ? '暂无可读取的变更记录。' : 'No change record available.')}</p>
              : null}
      {sessionId && value === 'tasks' && data.tasks && <Tasks data={data.tasks} sessionId={sessionId} active={active && tab === value} language={language}/>}
      {sessionId && value === 'changes' && data.changes && <Changes data={data.changes} language={language}/>}
    </div>)}
    {([statusTab.id, navigationTab.id] as const).map(value => supplementary?.[value] && <div key={value}
      className={`web-inspector-body ${value === 'navigation' ? 'android-turns' : 'android-status'}`}
      role="tabpanel" id={`${id}-panel-${value}`} aria-labelledby={`${id}-${value}`} hidden={tab !== value} tabIndex={tab === value ? 0 : -1}>
      {supplementary[value]}</div>)}
  </section>;
}
