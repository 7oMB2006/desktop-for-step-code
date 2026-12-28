import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, CircleAlert, Folder, History, RotateCw, Search, Square, Terminal, X } from 'lucide-react';
import { PluginShortcutIcon } from './PluginActionGroup';
import { IconButton } from './IconButton';
import { WorkbenchSearch } from './WorkbenchSearch';
import { ScrollThumb } from './ConversationScrollThumb';
import { sameManagedService, type ManagedRuntimeService, type RuntimeTask, type RuntimeTaskReport } from './runtime-tasks';
import { runtimeBlockerLabel, runtimeTaskDuration, runtimeTaskEvents, runtimeTaskLabel } from './runtime-task-labels';
import './runtime-tasks.css';

export function RuntimeTasksView({ language, onBack, currentRuntimeId, onRestartSession, embedded = false }: {
  language: string; onBack: () => void; currentRuntimeId?: string; onRestartSession?: () => Promise<void>; embedded?: boolean;
}) {
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const [report, setReport] = useState<RuntimeTaskReport>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmation, setConfirmation] = useState<{ task: RuntimeTask; action: 'stop' | 'restart' }>();
  const [serviceConfirmation, setServiceConfirmation] = useState<{ service: ManagedRuntimeService; action: 'stop' | 'restart' }>();
  const [logs, setLogs] = useState<{ task: RuntimeTask; text: string }>();
  const [now, setNow] = useState(Date.now);
  const alive = useRef(true);
  const sequence = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current?.querySelector('h1')?.focus({ preventScroll: true });
    return () => {
      if (!panel.current?.contains(document.activeElement)) return;
      document.querySelector<HTMLButtonElement>('.runtime-tasks-entry')?.focus({ preventScroll: true });
    };
  }, []);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setPending(true);
    try {
      const next = await window.desktop!.runtimeTasks();
      if (alive.current && sequence.current === current) {
        setReport(next); setError('');
        setConfirmation(previous => previous && next.sessions.some(session => session.tasks.some(task =>
          sameTask(task, previous.task) && task.actions.includes(previous.action))) ? previous : undefined);
        setServiceConfirmation(previous => previous && next.services?.some(service =>
          sameManagedService(service, previous.service)) ? previous : undefined);
        setLogs(previous => previous && next.sessions.some(session => session.tasks.some(task => sameTask(task, previous.task))) ? previous : undefined);
      }
    } catch {
      if (alive.current && sequence.current === current) setError(language === 'zh' ? '无法读取运行状态，请重试。' : 'Could not read runtime status. Try again.');
    } finally { if (alive.current && sequence.current === current) setPending(false); }
  }, [language]);
  useEffect(() => { alive.current = true; void refresh(); return () => { alive.current = false; sequence.current++; }; }, [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const perform = async (task: RuntimeTask, action: 'logs' | 'stop' | 'restart') => {
    setConfirmation(undefined); setError(''); setPending(true);
    try {
      const result = await window.desktop!.runtimeTaskAction(task, action);
      if (!alive.current) return;
      if (action === 'logs') setLogs({ task, text: result.logs ?? '' });
      await refresh();
    } catch {
      if (alive.current) { setError(t('操作未完成，请刷新状态后重试。', 'The action did not complete. Refresh the status and try again.')); setPending(false); }
    }
  };
  const performService = async (service: ManagedRuntimeService, action: 'stop' | 'restart') => {
    setServiceConfirmation(undefined); setError(''); setPending(true);
    try {
      await window.desktop!.managedTaskAction(service.taskId, action);
      if (alive.current) await refresh();
    } catch {
      if (alive.current) { setError(t('操作未完成，请刷新状态后重试。', 'The action did not complete. Refresh the status and try again.')); setPending(false); }
    }
  };
  const retryProvider = async () => {
    setError(''); setPending(true);
    try {
      await window.desktop!.retryProviderSettings();
      if (alive.current) await refresh();
    } catch {
      if (alive.current) { setError(t('重试未完成，请刷新状态后再次尝试。', 'Retry did not complete. Refresh the status and try again.')); setPending(false); }
    }
  };
  const term = query.trim().toLowerCase();
  const matches = (...values: (string | number)[]) => values.some(value => String(value).toLowerCase().includes(term));
  const services = report?.services?.filter(service => matches(service.pluginId, service.port)) ?? [];
  const sessions = report?.sessions.flatMap(session => {
    if (!term || matches(session.title, session.workspace, session.sessionId)) return [session];
    const tasks = session.tasks.filter(task => matches(runtimeTaskLabel(task.label, language), task.taskId, ...task.ports ?? []));
    return tasks.length ? [{ ...session, tasks }] : [];
  }) ?? [];
  const count = services.length + sessions.reduce((sum, s) => sum + (s.tasks.length || s.commandCount || 0), 0);
  const unknown = sessions.some(s => s.phase === 'unknown');
  const changeQuery = (value: string) => {
    setQuery(value); setServiceConfirmation(undefined); setConfirmation(undefined); setLogs(undefined);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  return <section ref={panel} tabIndex={-1} className="runtime-tasks workbench-surface" aria-label={t('后台任务', 'Background tasks')}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
      event.stopPropagation();
      if (confirmation || serviceConfirmation) { setConfirmation(undefined); setServiceConfirmation(undefined); }
      else if (logs) setLogs(undefined);
      else if (query) changeQuery('');
      else onBack();
    }}>
    <header className="workbench-heading workbench-column" data-list="true">
      <div className="workbench-title">
        <IconButton title={embedded ? t('返回供应商设置', 'Back to providers') : t('返回会话', 'Back to conversation')} onClick={onBack}><ArrowLeft size={17}/></IconButton>
        <Activity size={20} aria-hidden="true"/><h1 tabIndex={-1}>{t('后台任务', 'Background tasks')}</h1>
        <span className="workbench-count" role="status" aria-busy={pending}>{!report ? (pending ? t('刷新中…', 'Refreshing…') : t('未读取', 'Unavailable'))
          : unknown ? t('部分状态未知', 'Incomplete') : t(`${count} 项任务`, `${count} ${count === 1 ? 'task' : 'tasks'}`)}</span>
      </div>
      <WorkbenchSearch label={t('搜索会话、插件或端口', 'Search chats, plugins or ports')} clearLabel={t('清除搜索', 'Clear search')} value={query} onChange={changeQuery}/>
      <div className="workbench-actions"><IconButton title={t('刷新', 'Refresh')} disabled={pending} onClick={() => void refresh()}><RotateCw size={15}/></IconButton></div>
    </header>
    <div className="workbench-scroll-frame"><div ref={scroll} id="runtime-tasks-scroll" className="runtime-tasks-scroll workbench-scroll"><div className="runtime-tasks-content workbench-column">
      {error && <p role="alert" className="runtime-tasks-error">{error}</p>}
      {report && report.provider.status !== 'applied' && <section className="runtime-provider-notice" aria-label={t('供应商配置状态', 'Provider settings status')}>
        <CircleAlert size={16}/><div><h2>{report.provider.status === 'failed' ? t('供应商配置已保存，应用失败', 'Provider settings saved, but application failed')
          : report.provider.status === 'applying' ? t('正在应用供应商配置', 'Applying provider settings') : t('供应商配置已保存，等待应用', 'Provider settings saved, waiting to apply')}</h2>
        {report.provider.blockers.filter(b => b.reason !== 'failed').map((blocker, index) => <p key={`${blocker.reason}:${index}`}>
          {report.sessions.find(s => s.runtimeId === blocker.runtimeId)?.title} {runtimeBlockerLabel(blocker, language)}</p>)}
        {report.provider.projectedVersion !== undefined && <p>{t('新会话使用版本', 'New sessions use version')}: {report.provider.projectedVersion}</p>}</div>
        {report.provider.status === 'failed' && <button type="button" disabled={pending} onClick={() => void retryProvider()}>{t('重试应用', 'Retry application')}</button>}
      </section>}
      {report && !sessions.length && !services.length && <div className="scheduled-empty" role="status">
        {term ? <Search size={24}/> : <Activity size={24}/>}
        <h2>{term ? t('没有匹配的后台任务', 'No matching tasks') : t('暂无后台任务', 'No background tasks')}</h2>
        {term && <button type="button" onClick={() => changeQuery('')}>{t('显示全部任务', 'Show all tasks')}</button>}
      </div>}
      {services.length > 0 && <section className="runtime-task-session runtime-task-services">
        <h2>{t('插件服务', 'Plugin services')}</h2>
        {services.map(service => <div className="runtime-task-item" key={service.taskId}>
          <div className="runtime-task-row">
            <span className="workbench-item-mark"><PluginShortcutIcon icon={service.icon} desktop={{ icon: service.desktopIcon }}/></span>
            <div><strong>{service.pluginId}</strong><p><span className="runtime-live">{t('运行中', 'Running')}</span> · {t('端口', 'Port')}: {service.port} <span className="runtime-duration">· {t('运行时长', 'Running for')}: {runtimeTaskDuration(service.startedAt, now, language)}</span></p></div>
            <div className="runtime-task-actions">
              <IconButton title={t('重启', 'Restart')} disabled={pending} onClick={() => { setConfirmation(undefined); setServiceConfirmation({ service, action: 'restart' }); }}><RotateCw size={15}/></IconButton>
              <IconButton title={t('停止', 'Stop')} disabled={pending} onClick={() => { setConfirmation(undefined); setServiceConfirmation({ service, action: 'stop' }); }}><Square size={14}/></IconButton>
            </div>
          </div>
          {serviceConfirmation && sameManagedService(serviceConfirmation.service, service) && <div className="runtime-task-confirm" role="group" aria-label={t('确认服务操作', 'Confirm service action')}>
            <p>{serviceConfirmation.action === 'stop' ? t('停止此服务？', 'Stop this service?') : t('重启此服务？', 'Restart this service?')} {service.pluginId}</p>
            <p>{t('这会断开已打开的插件页面连接。', 'This will disconnect open plugin pages.')}</p>
            <button type="button" onClick={() => setServiceConfirmation(undefined)}>{t('取消', 'Cancel')}</button>
            <button type="button" disabled={pending} onClick={() => void performService(service, serviceConfirmation.action)}>{t('确认', 'Confirm')}</button>
          </div>}
        </div>)}
      </section>}
      {report && sessions.map(session => <section className="runtime-task-session" key={`${session.runtimeId}:${session.sessionId}`}>
        <div className="runtime-session-title"><h2 title={session.title ? undefined : session.sessionId}>{session.title || session.sessionId.slice(0, 8)}</h2>
        <span>{session.phase === 'running' ? t('会话运行中', 'Conversation running') : session.phase === 'idle' ? t('会话空闲', 'Conversation idle') : t('会话状态未知', 'Conversation status unknown')}
          {session.commandCount !== undefined && ` · ${t('后台命令', 'Background commands')}: ${session.commandCount}`}</span></div>
        <p className="runtime-workspace"><Folder size={13}/>{session.workspace}</p>
        {report.provider.projectedVersion !== undefined && <p>{t('此已打开会话使用版本', 'Version used by this open session')}: {session.providerVersion ?? t('未知', 'Unknown')}</p>}
        {session.blockers.filter(b => b.reason !== 'command').map((blocker, index) => <p key={`${blocker.reason}:${index}`}>{runtimeBlockerLabel(blocker, language)}</p>)}
        {session.tasks.map(task => <div className="runtime-task-item" key={`${task.hostId}:${task.taskId}`}>
          <div className="runtime-task-row">
          <span className="workbench-item-mark"><Terminal size={17}/></span>
          <div><strong>{runtimeTaskLabel(task.label, language)}</strong> <code title={task.taskId}>{task.taskId.slice(0, 8)}</code><p>{task.status === 'running' ? <span className="runtime-live">{t('运行中', 'Running')}</span> : task.status === 'stopped' ? t('已停止', 'Stopped') : t('已退出', 'Exited')}
            {task.startedAt ? ` · ${t('开始于', 'Started')}: ${new Date(task.startedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}` : ''}
            {task.status === 'running' && task.startedAt ? <> <span className="runtime-duration">· {t('运行时长', 'Running for')}: {runtimeTaskDuration(task.startedAt, now, language)}</span></> : null}</p>
            {(!!task.ports?.length || task.memoryBytes !== undefined || task.cpuPercent !== undefined) &&
              <p className="runtime-metrics">
                {!!task.ports?.length && <span>{t('端口', 'Ports')} <b>{task.ports.join(', ')}</b></span>}
                {task.memoryBytes !== undefined && <span>{t('内存', 'Memory')} <b>{(task.memoryBytes / 1048576).toFixed(1)} MiB</b></span>}
                {task.cpuPercent !== undefined && <span>CPU <b>{task.cpuPercent.toFixed(1)}%</b></span>}
              </p>}</div>
          <div className="runtime-task-actions">{task.actions.includes('logs') && <IconButton title={t('生命周期记录', 'Lifecycle events')} disabled={pending} onClick={() => void perform(task, 'logs')}><History size={16}/></IconButton>}
            {task.actions.includes('stop') && <IconButton title={t('停止', 'Stop')} disabled={pending} onClick={() => { setServiceConfirmation(undefined); setConfirmation({ task, action: 'stop' }); }}><Square size={14}/></IconButton>}
            {task.actions.includes('restart') && <IconButton title={t('重启', 'Restart')} disabled={pending} onClick={() => { setServiceConfirmation(undefined); setConfirmation({ task, action: 'restart' }); }}><RotateCw size={15}/></IconButton>}</div>
          </div>
          {confirmation && sameTask(confirmation.task, task) && <div className="runtime-task-confirm" role="group" aria-label={t('确认任务操作', 'Confirm task action')}>
            <p>{confirmation.action === 'stop' ? t('停止此任务？', 'Stop this task?') : t('重启此任务？', 'Restart this task?')} {runtimeTaskLabel(task.label, language)} · {task.taskId.slice(0, 8)}</p>
            <button type="button" onClick={() => setConfirmation(undefined)}>{t('取消', 'Cancel')}</button>
            <button type="button" disabled={pending} onClick={() => void perform(task, confirmation.action)}>{t('确认', 'Confirm')}</button>
          </div>}
          {logs && sameTask(logs.task, task) && <section className="runtime-task-logs" aria-label={t('生命周期记录', 'Lifecycle events')}>
            <h2>{t('生命周期记录', 'Lifecycle events')}</h2><IconButton title={t('关闭', 'Close')} onClick={() => setLogs(undefined)}><X size={15}/></IconButton>
            <p>{t('不包含命令输出。', 'Command output is not included.')}</p>
            {logs.text ? <ul>{runtimeTaskEvents(logs.text, language).map((event, index) => <li key={index}>{event}</li>)}</ul> : <p>{t('暂无记录。', 'No events available.')}</p>}
          </section>}
        </div>)}
        {session.commandCount !== undefined && session.commandCount > 0 && !session.tasks.length && <p>{t('运行时未提供命令明细，无法定向操作。', 'The runtime did not provide command details; individual actions are unavailable.')}</p>}
        {session.runtimeId === currentRuntimeId && session.commandCount !== undefined && session.commandCount > 0 && session.phase === 'idle' && onRestartSession &&
          <button type="button" disabled={pending} onClick={() => {
            setPending(true); setError('');
            void onRestartSession().then(refresh).catch(() => setError(t('会话重启未完成，请刷新状态后重试。', 'Session restart did not complete. Refresh and try again.'))).finally(() => setPending(false));
          }}>{t('重启此会话…', 'Restart this session...')}</button>}
      </section>)}
    </div></div><ScrollThumb scrollRef={scroll} scrollId="runtime-tasks-scroll" language={zh ? 'zh' : 'en'}
      className="workbench-scroll-thumb" label={t('后台任务滚动', 'Background tasks scroll')} messageCount={sessions.length + services.length} contentSelector=".runtime-tasks-content"/></div>
  </section>;
}

function sameTask(a: RuntimeTask, b: RuntimeTask): boolean {
  return a.runtimeId === b.runtimeId && a.sessionId === b.sessionId && a.hostId === b.hostId && a.taskId === b.taskId;
}
