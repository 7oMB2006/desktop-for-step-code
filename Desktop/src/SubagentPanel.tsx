import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, X } from 'lucide-react';
import type { Message } from './contracts';
import type { SubagentDisplayTask } from './conversation-presentation';
import { responsePresentation } from './conversation-presentation';
import { CronMessage } from './CronMessage';
import { AutoResumeMessage } from './AutoResumeMessage';
import { CompletionReviewNote } from './CompletionReviewNote';
import { AgentNotification, Tool, Text } from './ConversationMessages';
import { redactSubagentMessages, redactSensitiveLines, redactSensitiveText } from './subagent-redact';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { SubagentStatusIcon } from './SubagentStatusIcon';
import './subagent-panel.css';
import type { WorkflowState } from './workflow-state';
import { WorkflowAgentDetail, WorkflowOverview } from './WorkflowView';
import { AppMenu } from './AppMenu';
import { DisclosureChevron } from './DisclosureChevron';
import { workflowCount, workflowIcon } from './workflow-state';
import { BackgroundAgentsView, type BackgroundAgentPresentation } from './BackgroundAgentsView';
import type { BackgroundAgentClient, BackgroundAgentSelection } from './background-agents';

function SubagentTranscript({ task, ...props }: { task: SubagentDisplayTask } & Pick<Parameters<typeof Text>[0], 'language' | 'openImage' | 'onError'>) {
  // A child call's arguments and result text are new surfaces here, so credentials, cookies and
  // raw child environment values are filtered before the shared Tool renderer sees them.
  const redacted = useMemo(() => redactSubagentMessages(task.messages), [task.messages]);
  // The dispatched task is shown in the head, so the subagent's own copy of it is skipped here.
  const nested = responsePresentation(redacted.messages
    .map((message: Message, index: number) => ({ message, index }))
    .filter(entry => entry.message.role !== 'user'));
  return <>
    {redacted.redacted > 0 && <p className="subagent-note">{props.language === 'zh'
      ? `已隐去 ${redacted.redacted} 行疑似凭据内容。`
      : `${redacted.redacted} line(s) that looked like credentials were hidden.`}</p>}
    {nested.content.map(item => item.type === 'tool'
      ? <Tool key={item.key} item={item} active={false} {...props}/>
      : item.type === 'cron' ? <CronMessage key={item.key} notice={item.notice} index={item.index} language={props.language}/>
      : item.type === 'auto-resume' ? <AutoResumeMessage key={item.key} index={item.index} language={props.language} manual={item.manual}/>
      : item.type === 'completion-review' ? <CompletionReviewNote key={item.key} index={item.index} result={item.result} language={props.language}/>
      : item.type === 'agent-notification' ? <AgentNotification key={item.key} index={item.index} report={item.report} language={props.language}/>
      : item.type === 'image' ? null
        : <div className="lane-text" key={item.key}><Text text={item.block.text ?? ''} {...props}/></div>)}
  </>;
}

function SubagentContent({ task, onBackground, ...props }: { task: SubagentDisplayTask; onBackground?: () => void }
  & Pick<Parameters<typeof Text>[0], 'language' | 'openImage' | 'onError'>) {
  const zh = props.language === 'zh';
  const state = task.status === 'completed' ? 'done' : task.status === 'running' ? 'running' : task.status === 'queued' ? 'pending' : task.status === 'skipped' ? 'skipped' : task.status === 'aborted' ? 'stopped' : task.status === 'unknown' ? 'unknown' : 'failed';
  const status = task.status === 'aborted' ? zh ? '已终止' : 'Stopped'
    : { pending: zh ? '待执行' : 'Pending', skipped: zh ? '已跳过' : 'Skipped', running: zh ? '进行中' : 'In progress', done: zh ? '完成' : 'Done', failed: zh ? '失败' : 'Failed', stopped: zh ? '已终止' : 'Stopped', unknown: zh ? '结果未知' : 'Outcome unknown' }[state];
  // Activity only arrives with the final result; a running subagent has none yet.
  const hasTranscript = task.messages.some(message => message.role !== 'user' && message.display !== false);
  // Records keep a bounded output tail instead of a child transcript, so settled steps still show
  // what the child produced even when no transcript rode along.
  const output = useMemo(() => redactSensitiveLines(task.output ?? ''), [task.output]);
  const agent = task.displayName || redactSensitiveText(task.agent);
  const description = redactSensitiveText(task.task);
  const model = task.model ? redactSensitiveText(task.model) : undefined;
  const actual = task.desktopModel;
  const source = actual && { role: zh ? '角色默认' : 'Role default', inherited: zh ? '继承' : 'Inherited',
    definition: zh ? '角色定义' : 'Role definition', explicit: zh ? '本次指定' : 'Explicit selection' }[actual.source];
  const settled = state === 'done' || state === 'failed' || state === 'stopped';
  return <div className="subagent-body" data-agent-state={task.status}>
    <div className="subagent-head">
      <span className="lane-type">{agent || (zh ? '子代理' : 'Subagent')}</span>
      <span className="subagent-status" data-lane-state={task.status} role="img" aria-label={status}>
        <SubagentStatusIcon state={state} language={props.language}/>
      </span>
      {task.turns ? <span className="subagent-meta">{zh ? '轮次' : 'Turns'} {task.turns}</span> : null}
    </div>
    <div className="subagent-execution-kind"><span>{task.backgroundAgentId ? zh ? '后台任务' : 'Background task' : zh ? '前台调用' : 'Foreground call'}</span>
      {task.backgroundAgentId && onBackground && <button type="button" onClick={onBackground}><ArrowUpRight size={12}/>{zh ? '查看后台详情' : 'Open background details'}</button>}</div>
    {actual ? <p className="subagent-note subagent-model-evidence">{zh ? '实际用模' : 'Model used'}: {redactSensitiveText(`${actual.provider}/${actual.id}`)} · {actual.effort} · {source}</p>
      : (model || settled) && <p className="subagent-note subagent-model-evidence">{zh ? '实际用模未确认' : 'Model not verified'}{model ? ` · ${model}` : ''}</p>}
    {task.modelError && <p className="subagent-note subagent-model-evidence" role="status">{redactSensitiveText(task.modelError)}</p>}
    <p className="subagent-task">{description || (zh ? '无任务描述' : 'No task description')}</p>
    <p className="subagent-note">{zh
      ? '只读记录。子代理由主会话分发任务后独立执行，此处无法与它对话，也无法追加指令。'
      : 'Read-only record. The subagent runs on its own after the dispatch; you cannot talk to it or send follow-ups here.'}</p>
    {task.omitted && <p className="subagent-note">{zh
      ? '这一步的完整记录未随本次调用返回，实际角色和状态尚未确认。'
      : 'The full record for this step was not returned; its role and status are unconfirmed.'}</p>}
    <div className="subagent-transcript">
      {hasTranscript ? <SubagentTranscript task={task} {...props}/>
        : settled && output.text ? <>
          {output.redacted > 0 && <p className="subagent-note">{zh
            ? `已隐去 ${output.redacted} 行疑似凭据内容。`
            : `${output.redacted} line(s) that looked like credentials were hidden.`}</p>}
          <div className="lane-text"><Text text={output.text} {...props}/></div>
        </>
        : state === 'unknown' ? <p className="panel-empty">{task.statusDetail === 'inactive'
          ? zh ? '历史没有最终状态，当前运行时未在执行这条记录。' : 'History has no final state and the current runtime is not executing this record.'
          : zh ? '历史没有最终状态，当前执行状态尚未确认。' : 'History has no final state and current execution has not been confirmed.'}</p>
        : task.omitted ? <p className="panel-empty">{zh
          ? '超出展示预算，过程与产出未随本次结果返回。'
          : 'Beyond the display budget; no activity or output was returned for this step.'}</p>
        : state === 'running' ? <p className="panel-empty">{zh
          ? task.backgroundAgentId ? '运行中。后台任务未返回过程记录。' : '运行中。过程数据要等这个子代理跑完才随结果一起到达。'
          : task.backgroundAgentId ? 'Running. No activity record returned for this background task.' : 'Running. Its activity arrives with the result once it finishes.'}</p>
          : <p className="panel-empty">{state === 'pending' ? zh ? '等待前序步骤或可用执行名额。' : 'Waiting for earlier steps or execution capacity.'
            : state === 'skipped' ? zh ? '链路已停止，这一步没有执行。' : 'The chain stopped before this step ran.'
              : zh ? '无过程记录。' : 'No activity recorded.'}</p>}
    </div>
  </div>;
}

export function SubagentPanel({ open, replaced, overlay, expanded, task, workflows = [], workflowId, view = 'agent', agentId, onView, onWorkflow, onAgent,
  runtimeId, sessionId, connected = false, selectedLaneId, onBackground, backgroundClient, backgroundPresentation,
  backgroundAgent, onBackgroundAgent, ...props }: {
  open: boolean; replaced: boolean; overlay: boolean; expanded: boolean; task: SubagentDisplayTask | null;
  workflows?: WorkflowState[]; workflowId?: string | null; view?: 'overview' | 'agent' | 'background'; agentId?: string | null;
  onView?: (view: 'overview' | 'agent' | 'background') => void; onWorkflow?: (id: string) => void; onAgent?: (id: string) => void;
  runtimeId?: string; sessionId?: string; connected?: boolean; selectedLaneId?: string;
  onBackground?: (laneId: string) => void; backgroundClient?: BackgroundAgentClient;
  backgroundPresentation?: BackgroundAgentPresentation;
  backgroundAgent?: BackgroundAgentSelection; onBackgroundAgent?: (selection: BackgroundAgentSelection) => void;
  language: 'zh' | 'en'; onClose: () => void; onToggleExpanded: () => void;
  openImage: (src: string, name: string, anchor: HTMLElement) => void; onError: (message: string) => void;
}) {
  const [present, setPresent] = useState(open);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useEffect(() => { setMenuOpen(false); }, [open, view, workflowId]);
  if (open && !present) setPresent(true);
  useLayoutEffect(() => {
    if (!open && matchMedia('(prefers-reduced-motion: reduce)').matches) setPresent(false);
  }, [open]);
  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  if (!present) return null;
  const zh = props.language === 'zh';
  const flow = workflows.find(flow => flow.toolCallId === workflowId);
  const agent = flow?.agents.find(agent => agent.id === agentId);
  return <div className={`subagent-track${open ? ' is-open' : ''}${overlay ? ' is-overlay' : ''}${replaced ? ' is-replaced' : ''}`}>
    <aside className={`subagent-panel right-inspector-surface${expanded ? ' is-expanded' : ''}${open ? '' : ' is-closing'}`} id="subagent-panel"
      aria-label={zh ? '子代理记录' : 'Subagent record'} aria-hidden={!open} inert={!open}>
      <header className="right-panel-header">
        <ChevronRight size={15}/>
        <h2>{zh ? '子代理' : 'Subagents'}</h2>
        <RightPanelExpandButton expanded={expanded} onToggle={props.onToggleExpanded} language={props.language}/>
        <button type="button" className="icon-button" aria-label={zh ? '关闭面板' : 'Close panel'} onClick={props.onClose}><X size={16}/></button>
      </header>
      {(flow || workflows.length > 0 || runtimeId) && <div className="workflow-tabs subagent-view-tabs" aria-label={zh ? '子代理视图' : 'Subagent view'}>
        <div className="subagent-view-overviews" role="group" aria-label={zh ? '总览与管理' : 'Overview and management'}>
          <button type="button" aria-pressed={view === 'overview'} onClick={() => onView?.('overview')}>{zh ? '编排' : 'Orchestration'}</button>
          {runtimeId && <button type="button" aria-pressed={view === 'background'} onClick={() => onView?.('background')}>{zh ? '后台任务' : 'Background tasks'}</button>}
        </div>
        <button className="subagent-view-detail" type="button" aria-pressed={view === 'agent'} disabled={!agent && !task && !backgroundAgent}
          onClick={() => onView?.('agent')}>{zh ? '代理详情' : 'Agent details'}</button>
      </div>}
      {view === 'overview' && workflows.length > 1 && <div className="workflow-run-picker">
        <button ref={menuAnchor} type="button" aria-label={zh ? '选择编排记录' : 'Choose workflow'}
          aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}>
          <span>{flow?.name === 'inline' ? 'Ultracode' : flow?.name || 'Ultracode'} · {zh ? `第 ${workflows.findIndex(run => run.toolCallId === flow?.toolCallId) + 1} 次` : `Run ${workflows.findIndex(run => run.toolCallId === flow?.toolCallId) + 1}`}</span>
          <DisclosureChevron/>
        </button>
        <AppMenu anchor={menuAnchor} open={open && menuOpen} maxVisibleItems={5} label={zh ? '编排记录' : 'Workflow history'}
          selected={flow?.toolCallId} onClose={closeMenu} onSelect={id => onWorkflow?.(id)}
          items={[...workflows].reverse().map((run, index) => ({
            id: run.toolCallId,
            label: `${run.name === 'inline' ? 'Ultracode' : run.name} · ${zh ? `第 ${workflows.length - index} 次` : `Run ${workflows.length - index}`} · ${workflowCount(run)}`,
            icon: <SubagentStatusIcon state={workflowIcon(run.status)} language={props.language}/>,
          }))}/>
      </div>}
      <div className="workflow-pane" hidden={view !== 'overview'}>
        {flow ? <WorkflowOverview flow={flow} selected={agentId ?? undefined} onSelect={agent => onAgent?.(agent.id)} language={props.language}/>
          : <p className="panel-empty">{zh ? '暂无编排记录' : 'No orchestration recorded'}</p>}
      </div>
      <div className="workflow-pane" hidden={view !== 'agent' || Boolean(backgroundAgent)}>
        {agent ? <WorkflowAgentDetail agent={agent} language={props.language}/>
          : task ? <SubagentContent key={`${task.agent}:${task.task}`} task={task}
            onBackground={task.backgroundAgentId && onBackground ? () => onBackground(task.backgroundAgentId!) : undefined} {...props}/>
            : <p className="panel-empty">{zh ? '从编排中选择一个代理' : 'Select an agent from orchestration'}</p>}
      </div>
      <div className="workflow-pane" hidden={view !== 'background' && !(view === 'agent' && backgroundAgent)}>
        <BackgroundAgentsView key={`${runtimeId}:${sessionId}`} open={open && (view === 'background' || view === 'agent' && Boolean(backgroundAgent))} runtimeId={runtimeId}
          sessionId={sessionId} connected={connected} selectedLaneId={selectedLaneId} client={backgroundClient} presentation={backgroundPresentation}
          detail={view === 'agent' ? backgroundAgent : undefined} onDetail={onBackgroundAgent} onBack={() => onView?.('background')} {...props}/>
      </div>
    </aside>
  </div>;
}
