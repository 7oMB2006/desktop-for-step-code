import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Folder, RefreshCw } from 'lucide-react';
import { ScheduledTasks, ScheduledTaskSelect, type ScheduledHistoryEntry, type ScheduledTaskView } from '../src/ScheduledTasks';
import { UsageOverviewView } from '../src/UsageOverviewView';
import type { CronHost } from '../src/contracts';
import type { RemoteScheduleHistory, RemoteScheduleWrite } from '../src/web-remote-project-tools';
import { translate, type Language, type Operations, type Project, type RemoteTransport, type Session } from './transport';
import './project-tools.css';

export type ProjectTool = 'usage' | 'schedules';
type ScheduleChange = RemoteScheduleWrite extends infer Action
  ? Action extends RemoteScheduleWrite ? Omit<Action, 'requestId'> : never : never;

function useProjectQuery<K extends ProjectTool>(transport: RemoteTransport, action: K, projectId: string) {
  const [value, setValue] = useState<Operations[K][1]>();
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const request = useRef<Promise<boolean> | undefined>(undefined);
  const refresh = useCallback(() => {
    if (request.current) return request.current;
    setPending(true);
    const reading = (async () => {
      try {
        const next = await transport.request(action, { projectId });
        if (active.current) { setValue(next); setFailed(false); }
        return true;
      } catch {
        if (active.current) setFailed(true);
        return false;
      } finally {
        request.current = undefined;
        if (active.current) setPending(false);
      }
    })();
    request.current = reading;
    return reading;
  }, [transport, action, projectId]);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { value, pending, failed, refresh, active };
}

function ProjectScope({ projects, project, select, label }: {
  projects: Project[]; project: Project; select(id: string): void; label: string;
}) {
  return <div className="android-tool-scope">
    <div><Folder size={15} aria-hidden="true"/><span>{label}</span></div>
    {projects.length > 1 ? <ScheduledTaskSelect label={label} value={project.id} onChange={select}
      options={projects.map(({ id, name }, index) => ({ id,
        label: projects.filter(row => row.name === name).length > 1 ? `${name} (${index + 1})` : name }))}/>
      : <strong title={project.name}>{project.name}</strong>}
  </div>;
}

export function AndroidProjectTool({ tool, projects, preferred, transport, language, canSchedule, close, registerBack, openChat }: {
  tool: ProjectTool; projects: Project[]; preferred?: string; transport: RemoteTransport; language: Language;
  canSchedule: boolean; close(): void; registerBack(back?: () => boolean): void; openChat(chat: Session): void;
}) {
  const t = translate(language);
  const [projectId, setProjectId] = useState(preferred);
  const project = projects.find(item => item.id === projectId) ?? projects[0];
  const scope = project && <ProjectScope projects={projects} project={project} select={setProjectId} label={t('项目', 'Project')}/>;
  return <section className="android-project-tool" data-tool={tool} aria-label={tool === 'usage' ? t('用量热力图', 'Usage heatmap') : t('定时任务', 'Schedules')}>
    {!project ? <><ToolHeader title={tool === 'usage' ? t('用量', 'Usage') : t('定时任务', 'Schedules')} back={t('返回会话', 'Back to chat')} close={close}/>
      <p className="android-tool-state" role="status">{t('暂无可用项目', 'No available projects')}</p></>
      : tool === 'usage' ? <ProjectUsage key={project.id} project={project} scope={scope} transport={transport} language={language} close={close}/>
        : <ProjectSchedules key={project.id} project={project} scope={scope} transport={transport} language={language}
          canSchedule={canSchedule} close={close} registerBack={registerBack} openChat={openChat}/>}
  </section>;
}

function ToolHeader({ title, back, close, refresh, pending }: {
  title: string; back: string; close(): void; refresh?: { label: string; action(): void }; pending?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <header className="android-tool-header">
    <button type="button" className="icon-button" aria-label={back} data-tooltip={back} onClick={close}><ArrowLeft size={19}/></button>
    <h1 tabIndex={-1} ref={heading}>{title}</h1>
    {refresh && <button type="button" className="icon-button" aria-label={refresh.label} data-tooltip={refresh.label} disabled={pending}
      onClick={refresh.action}><RefreshCw size={17}/></button>}
  </header>;
}

function ProjectUsage({ transport, project, scope, language, close }: {
  transport: RemoteTransport; project: Project; scope: React.ReactNode; language: Language; close(): void;
}) {
  const t = translate(language);
  const { value, pending, failed, refresh } = useProjectQuery(transport, 'usage', project.id);
  return <>
    <ToolHeader title={t('用量', 'Usage')} back={t('返回会话', 'Back to chat')} close={close} pending={pending}
      refresh={{ label: t('刷新统计', 'Refresh usage'), action: () => void refresh() }}/>
    <div className="android-tool-scroll">
      {scope}
      {failed && <p className="android-tool-state" role="alert">{value
        ? t('刷新失败，仍显示上次扫描结果。', 'Refresh failed. Showing the previous scan.')
        : t('暂时无法读取项目用量，请刷新重试。', 'Project usage is unavailable. Try refreshing.')}</p>}
      {value ? <UsageOverviewView embedded project overview={value} pending={pending} language={language} onRefresh={() => void refresh()}/>
        : pending && <p className="android-tool-state" role="status">{t('正在读取项目用量…', 'Loading project usage…')}</p>}
    </div>
  </>;
}

function ProjectSchedules({ transport, project, scope, language, canSchedule, close, registerBack, openChat }: {
  transport: RemoteTransport; project: Project; scope: React.ReactNode; language: Language; canSchedule: boolean;
  close(): void; registerBack(back?: () => boolean): void; openChat(session: Session): void;
}) {
  const t = translate(language);
  const { pending, value, failed, refresh, active } = useProjectQuery(transport, 'schedules', project.id);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [saved, setSaved] = useState('');
  const writing = useRef(false);
  const reload = async () => {
    if (writing.current) return;
    if (await refresh() && active.current) setNeedsCheck(false);
  };
  const change = async (input: ScheduleChange) => {
    if (!canSchedule || writing.current || pending || failed || needsCheck) throw new Error(t('请先刷新任务。', 'Refresh schedules first.'));
    writing.current = true; setSaved('');
    try {
      await transport.request('scheduleWrite', { projectId: project.id, change: { ...input, requestId: crypto.randomUUID() } });
      if (active.current) {
        const loaded = await refresh();
        if (active.current) setSaved(loaded ? t('定时任务已更新', 'Schedules updated')
          : t('操作已确认，列表刷新失败。', 'Change confirmed, but schedules could not be refreshed.'));
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'status-400') throw new Error(t('请核对五字段时间表达式和任务指令。', 'Check the five-field schedule and task instructions.'));
      if (active.current) setNeedsCheck(true);
      throw new Error(code === 'status-409'
        ? t('任务、宿主或权限可能已变化。请先刷新核对。', 'The task, host, or access may have changed. Refresh to check.')
        : t('未能确认操作是否生效。请先刷新核对，不要重复提交。', 'The result could not be confirmed. Refresh before submitting again.'));
    } finally { writing.current = false; }
  };
  const timezone = value?.timezone;
  const time = new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', {
    timeZone: timezone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const history = (row: RemoteScheduleHistory): ScheduledHistoryEntry => ({
    ...row, chat: row.session && { name: row.session.name, open: () => openChat(row.session!) },
  });
  const hosts = value?.hosts.map((host): CronHost & { writable: boolean } => ({ ...host, writable: !!host.writable, workspace: project.name, runtimeId: host.id,
    permission: host.permission === 'ask' || host.permission === 'approve-for-me' ? host.permission : undefined,
  })) ?? [];
  const tasks: ScheduledTaskView[] = value?.tasks.map(job => ({
    id: job.id, title: job.prompt.trim().split(/\r?\n/u)[0].slice(0, 64), prompt: job.prompt,
    workspace: project.name,
    schedule: job.intervalHours !== undefined ? t(`每 ${job.intervalHours} 小时`, `Every ${job.intervalHours} h`)
      : job.runAt !== undefined ? time.format(job.runAt) : job.cron,
    scheduleExpression: job.intervalHours === undefined && job.runAt === undefined ? job.cron : undefined,
    next: time.format(job.nextFireAt), recurring: job.recurring, durable: job.durable,
    host: job.online ? 'online' : 'offline', runtimeId: job.hostId, revision: job.revision, hostName: job.hostName,
    openHost: job.hostSession && (() => openChat(job.hostSession!)),
    expires: job.autoExpireAt !== undefined ? time.format(job.autoExpireAt) : undefined,
    paused: job.scheduling ? job.scheduling === 'paused' : job.desktopPausedAt !== undefined,
    scheduling: job.scheduling, canResume: job.runAt === undefined || job.runAt > Date.now(), history: job.history.map(history),
    associatedChat: job.associatedSession && { name: job.associatedSession.name, open: () => openChat(job.associatedSession!) },
  })) ?? [];
  const messages = [
    failed ? value ? t('刷新失败，仍显示上次结果。', 'Refresh failed. Showing the previous result.')
      : t('暂时无法读取任务。', 'Schedules could not be loaded.') : undefined,
    value?.issues.includes('unavailable') || value?.limited ? t('部分任务或历史暂不可见。', 'Some schedules or history are unavailable.') : undefined,
    value?.issues.includes('untrusted') ? t('未信任项目的持久任务不显示。', 'Durable tasks are not loaded for untrusted projects.') : undefined,
    !canSchedule ? t('只读。管理任务需在 Desktop 重新配对授权。', 'Read only. Pair again in Desktop to allow schedule management.') : undefined,
    canSchedule && value && !hosts.some(host => host.writable && !host.busy)
      ? !hosts.length ? t('请在 Desktop 启动项目宿主后再管理任务。', 'Start the project host in Desktop to manage schedules.')
        : t('当前没有空闲且权限匹配的调度宿主。', 'No idle scheduler host with eligible permissions.') : undefined,
  ].filter(Boolean);
  return <>
    <ScheduledTasks live remote jobs={tasks} hosts={hosts} onExit={close} registerBack={registerBack}
      scopeControl={<>{scope}{timezone && <p className="android-tool-timezone">{t('电脑时区', 'Desktop time zone')} · {timezone}</p>}</>}
      language={language} timezone={timezone} refreshing={pending} writesBlocked={pending || failed || needsCheck}
      issue={messages.join(' ')} onRefresh={() => void reload()}
      history={value?.history.length ? [{ workspace: project.id, entries: value.history.map(history) }] : []}
      onCreate={canSchedule ? ({ runtimeId: host, cron, prompt, recurring, durable }) =>
        change({ kind: 'create', host, cron, prompt, recurring, durable }) : undefined}
      onUpdate={canSchedule ? (task, revision, input) => change({ kind: 'update', task, revision, ...input }) : undefined}
      onDelete={canSchedule ? (task, revision) => {
        if (!revision) throw new Error(t('任务已变化，请先刷新。', 'The task changed. Refresh before trying again.'));
        return change({ kind: 'delete', task, revision });
      } : undefined}/>
    {saved && <p className="android-tool-receipt" role="status">{saved}</p>}
  </>;
}
