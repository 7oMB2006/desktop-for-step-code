import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowLeft, ArrowRight, EyeOff, Hand, LockKeyhole, MessagesSquare, PanelRight, ShieldCheck, Undo2, User, Wrench } from 'lucide-react';
import { WorkerMark, WorkerSignature } from './WorkerIdentity';
import { CodingViewport } from './CodingSurface';
import { localText, NativeControls, PrivateCoding, useNativeReading, type useNativeDrafts } from './WorkerNative';
import stepfun from './assets/providers/stepfun-color.svg';
import { BrowserConversation, Text } from './ConversationMessages';
import { ScrollThumb } from './ConversationScrollThumb';
import { DisclosureChevron } from './DisclosureChevron';
import { scrollKeyIntent, type ScrollIntent } from './conversation-scroll';
import { WorkerInspector, workerStatus, useWorkerDraft } from './WorkerSidebar';
import { approvalBlock, workerRole } from './worker-sidebar';
import { groupWorkerLines, mergeWorkerPage, workerLines, type ToolLine } from './worker-transcript';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import type { InterfacePreferences } from './interface-presets';
import type { WorkerBridge, WorkerDetail, WorkerReading, WorkerRow, WorkerTimelineEvent, WorkerTimelinePage } from './worker-management';
import type { SessionLabel } from './session-labels';

type Props = {
  callerAvatar?: string;
  approvalVisit?: number;
  composerOptions: import('./WorkerNative').NativeComposerOptions;
  nativeDrafts: ReturnType<typeof useNativeDrafts>;
  native?: ReturnType<typeof useNativeReading>;
  tool?: string; closeTool(): void;
  sideQuestion(question: string): void;
  transcript: React.RefObject<HTMLDivElement | null>;
  navigation(turns: import('./ConversationNavigation').ConversationTurn[]): void;
  onOpenSubagent: (task: import('./conversation-presentation').SubagentDisplayTask) => void;
  onOpenWorkflow: (id: string) => void;
  settings: InterfacePreferences; revision: number;
  titleHost: HTMLDivElement | null;
  row: WorkerRow; binding: string; bridge: WorkerBridge; language: 'zh' | 'en'; labels: SessionLabel[]; close(): void;
};
type Turn = { detail: WorkerReading; page: WorkerTimelinePage; events: WorkerTimelineEvent[] };
type Position = { top: number; tail: boolean; depth: number; end?: string; folded: Map<string, boolean> };
// Keep navigation metadata only. Never cache text, credentials or private conversations here.
const positions = new Map<string, Position>();
function position(key: string): Position {
  const value = positions.get(key) ?? { top: 0, tail: true, depth: 4, folded: new Map<string, boolean>() };
  positions.delete(key);
  positions.set(key, value);
  if (positions.size > 32) positions.delete(positions.keys().next().value!);
  return value;
}
const noop = () => {};
const states: Record<string, [string, string]> = {
  'policy:ask:local': ['请求批准 · 由你审批', 'Ask · Local review'],
  'policy:ask:caller': ['请求批准 · 由派工方审批', 'Ask · Caller review'],
  'policy:approve-for-me:caller': ['代我批准 · 例外交给派工方', 'Approve for Me · Caller reviews exceptions'],
  'policy:approve-for-me:local': ['代我批准 · 例外交给你', 'Approve for Me · You review exceptions'],
  'policy:full-access:caller': ['已切换为完全访问', 'Switched to Full Access'],
  'policy:full-access:local': ['已切换为完全访问', 'Switched to Full Access'],
  'review:automatic': ['已按会话权限自动批准', 'Automatically approved by session policy'],
  'review:caller': ['已处理修复审批', 'Reviewed the repair'],
  'review:local': ['你已处理修复审批', 'You reviewed the repair'],
  'review:escalated': ['已转交你审批', 'Escalated to you'],
  rework: ['要求返工', 'Requested changes'],
  end_turn: ['本轮执行结束', 'Turn finished'], cancelled: ['已停止', 'Stopped'],
  max_tokens: ['达到上限', 'Limit reached'], unconfirmed: ['结果不明', 'Unconfirmed'],
  accepted: ['已验收', 'Accepted'], recycled: ['公开回答已回收', 'Public reply removed'],
  'control:taking': ['正在接管', 'Taking control'], 'control:local': ['你已接手 · 仅本机可见', 'You took control · Local only'],
  'control:returning': ['正在交还', 'Returning control'], 'control:returned': ['已交还控制权', 'Control returned'],
  'control:frozen': ['控制权冻结', 'Control frozen'], 'edit:pending': ['修复待审批', 'Repair pending review'],
  'control:converting': ['开始转入普通会话', 'Transfer started'], 'control:converted': ['已转入独立会话', 'Transferred to independent chat'],
  'edit:applying': ['正在写入隔离工作树', 'Applying to isolated worktree'],
  'edit:applied': ['已写入隔离工作树', 'Applied to isolated worktree'],
  'edit:stale': ['提案已失效', 'Proposal expired'], 'edit:unknown': ['写入未确认', 'Write unconfirmed'],
  'edit:rejected': ['已拒绝修复', 'Repair rejected'], archive: ['已归档', 'Archived'],
  hibernate: ['已申请休眠', 'Hibernation requested'], retain: ['申请长期保留', 'Retention requested'],
  recycle: ['申请回收', 'Removal requested'], 'decision:approved': ['已批准申请', 'Approved'],
  'decision:rejected': ['已拒绝申请', 'Declined'],
};
const tools: Record<string, [string, string]> = {
  list: ['列出目录', 'List directory'], read: ['读取文件', 'Read file'], search: ['搜索文件', 'Search file'],
  check: ['语法检查', 'Syntax check'], cases: ['函数回归', 'Function tests'], propose: ['提出修复', 'Propose repair'],
};

function WorkerTools({ items, running, zh, initial, remember }: {
  remember(value: boolean): void;
  items: ToolLine[]; running: boolean; zh: boolean; initial: boolean;
}) {
  const [expanded, setExpanded] = useState(initial);
  const { details, body } = useAnimatedDisclosure(expanded);
  const pending = items.find(item => item.status === 'in_progress');
  const live = running && !!pending;
  const title = pending || items.length === 1 ? tools[(pending ?? items[0]).action][zh ? 0 : 1]
    : zh ? `${items.length} 次工具调用` : `${items.length} tool calls`;
  const state = live ? 'running' : pending ? 'missing' : items.some(item => item.status === 'failed') ? 'failed' : 'done';
  return <details ref={details} className={`process-tool ${state}`} data-expanded={expanded} data-tool-state={state}>
    <summary aria-expanded={expanded} onClick={e => { e.preventDefault(); remember(!expanded); setExpanded(!expanded); }}>
      <Wrench size={14}/><span className={live ? 'worker-live' : ''}>{title}</span>
      <span className="thinking-chevron"><DisclosureChevron/></span>
    </summary>
    <div ref={body} inert={!expanded}>{items.map(item => <div key={item.seq} className={`worker-event worker-tool ${item.status}`}>
      <span>{tools[item.action][zh ? 0 : 1]}</span>
      {item.status === 'completed' ? (zh ? '完成' : 'Done') : item.status === 'failed' ? (zh ? '失败' : 'Failed')
        : running ? (zh ? '执行中' : 'Running') : (zh ? '结果缺失' : 'Result missing')}
      <time>{new Date(item.time).toLocaleTimeString()}</time>
    </div>)}</div>
  </details>;
}

function LocalHistory({ bridge, binding, row, view, language }: Pick<Props, 'bridge' | 'binding' | 'row' | 'language'> & { view: string }) {
  const [history, set] = useState<Awaited<ReturnType<WorkerBridge['workerLocalHistory']>> | null>();
  const zh = language === 'zh';
  useEffect(() => {
    let current = true;
    void bridge.workerLocalHistory(binding, row.taskId, row.attemptId, view)
      .then(result => { if (current) set(result); }, () => { if (current) set(null); });
    return () => { current = false; };
  }, [bridge, binding, row.taskId, row.attemptId, view]);
  if (history === null) return <p role="status">{zh ? '本机历史不可用' : 'Local history unavailable'}</p>;
  if (!history) return null;
  const messages = [...history.turns.flatMap(t => [{ role: 'user', content: t.prompt }, { role: 'assistant', content: t.reply }]),
    ...history.messages];
  if (!messages.length) return null;
  return <section className="worker-local-history">
    {messages.map((message, i) => typeof message.content === 'string' && message.content &&
      <div className={`message ${message.role}`} key={i}><div className="message-body">
        <Text text={message.role === 'user' ? localText(message.content) : message.content} language={language} openImage={noop} onError={noop}/>
      </div></div>)}
  </section>;
}

function TranscriptTurn({ turn, index, language, settings, revision, row, saved, bridge, binding }: { turn: Turn; index: number; saved: Position } & Pick<Props, 'language' | 'settings' | 'revision' | 'row' | 'bridge' | 'binding'>) {
  const { detail, page, events } = turn;
  const author = events[0]?.identity;
  const caller = author?.name ?? row.caller;
  const signature = <WorkerSignature name={caller} preset={author?.preset ?? row.preset} avatar={author?.avatar}/>;
  const zh = language === 'zh', locale = zh ? 0 : 1;
  const lines = useMemo(() => groupWorkerLines(workerLines(events), settings.groupTools || settings.compactProcess),
    [events, settings]);
  const running = detail.phase === 'running';
  const [expanded, setExpanded] = useState(false);
  const archived = detail.control === 'returned' || detail.attemptId === row.attemptId && row.nativePhase === 'review';
  const history = archived && <LocalHistory key={row.attemptId} view={detail.attemptId} {...{ bridge, binding, row, language }}/>;
  const returned = lines.findIndex(line => line.kind === 'state' && line.text === 'control:returned');
  const hasTakeover = lines.some(line => line.kind === 'state' && line.text === 'control:local');
  return <article className="worker-turn" data-attempt={detail.attemptId} data-message-index={index}>
    {!page.recorded && <p className="worker-event">{page.cleared ? (zh ? '本轮时间线已清除' : 'Timeline removed')
      : (zh ? '本轮未留存派工原文' : 'Original request not retained')}</p>}
    {lines.map((line, index) => {
      const next = lines[index + 1];
      if (line.kind === 'state' && line.text === 'end_turn' && next?.kind === 'state' && next.text === 'control:local') return null;
      if (line.kind === 'state') return <Fragment key={line.seq}>
        {index === returned && history}
        <div className="worker-event worker-divider" title={new Date(line.time).toLocaleString()}>
          {line.text === 'control:local' && <LockKeyhole size={13}/>}
          {['accepted', 'rework', 'review:caller', 'review:escalated'].includes(line.text) &&
            <span className="worker-divider-caller">{signature}</span>}
          {line.text === 'end_turn' && detail.evidence?.budget?.forcedFinish
            ? (zh ? '已提交阶段报告' : 'Partial report submitted')
            : row.directRepair && line.text === 'edit:applying' ? (zh ? '正在写入原项目' : 'Applying to original project')
            : row.directRepair && line.text === 'edit:applied' ? (zh ? '已写入原项目' : 'Applied to original project')
            : states[line.text]?.[locale] ?? line.text}</div></Fragment>;
      const key = `${detail.attemptId}:${line.seq}:${revision}`;
      if (line.kind === 'tools') return settings.hideProcess ? null : <WorkerTools
        key={key} items={line.items} running={running} initial={saved.folded.get(key) ?? settings.toolsExpanded}
        remember={value => saved.folded.set(key, value)} zh={zh}/>;
      const request = line.kind === 'request';
      return <div key={line.seq} className={`message ${request ? 'user worker-request' : 'assistant'}`}
        data-border={request ? author?.border : undefined}
        style={request && author ? { '--worker-color': author.color } as React.CSSProperties : undefined}>
        {request && <span className="worker-signature">{signature}</span>}
        <div className="message-body"><Text text={line.text} language={language} openImage={noop} onError={noop}
          streaming={!request && running && index === lines.length - 1}/></div>
      </div>;
    })}
    {!page.recorded && !settings.hideProcess && !!detail.tools.length && <>
      <button className="worker-event worker-disclose" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {zh ? `工具记录 · ${detail.tools.length}` : `Tool records · ${detail.tools.length}`}<DisclosureChevron/></button>
      {expanded && detail.tools.map(tool => <div className="worker-event" key={tool.id}>
        {tools[tool.action]?.[locale]} · {tool.status}</div>)}
    </>}
    {!page.recorded && detail.summary && !page.recycled && <div className="message assistant"><div className="message-body">
      <Text text={detail.summary} language={language} openImage={noop} onError={noop} streaming={running}/></div></div>}
    {page.incomplete && <p className="worker-event">{zh ? '记录不完整' : 'Incomplete history'}</p>}
    {!hasTakeover && (archived || detail.control === 'local') && <div className="worker-event worker-divider">
      <LockKeyhole size={13}/>{zh ? '仅本机可见' : 'Local only'}</div>}
    {returned < 0 && history}
    {!page.recorded && <div className="worker-event">{workerStatus({ ...row, ...detail,
      edit: row.attemptId === detail.attemptId ? row.edit : undefined }, zh)}</div>}
  </article>;
}

// Private text never joins the paged transcript or its navigation cache.
function PrivateTurns({ bridge, row, language }: Pick<Props, 'bridge' | 'row' | 'language'>) {
  const zh = language === 'zh';
  const [turns, setTurns] = useState<WorkerDetail['privateTurns']>();
  const [failed, setFailed] = useState(false);
  const { taskId, attemptId, generation } = row;
  useEffect(() => {
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const detail = await bridge.workerDetail(taskId, attemptId).catch(() => undefined);
      if (disposed) return;
      const valid = detail?.taskId === taskId && detail.attemptId === attemptId
        && detail.control === 'local' && detail.generation === generation;
      setTurns(valid ? detail.privateTurns : undefined);
      setFailed(!detail);
      if (valid || !detail) timer = setTimeout(refresh, 750);
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [bridge, taskId, attemptId, generation]);
  if (failed) return <p role="alert">{zh ? '本机私聊暂不可用' : 'Private chat unavailable'}</p>;
  if (!turns?.length) return null;
  return <section className="worker-local-turns" aria-label={zh ? '本机私聊' : 'Private chat'}>
    {turns.map((turn, index) => <div key={index}>
      <div className="message user"><div className="message-body">
        <Text text={turn.prompt} language={language} openImage={noop} onError={noop}/>
      </div></div>
      {turn.reply && <div className="message assistant"><div className="message-body">
        <Text text={turn.reply} language={language} openImage={noop} onError={noop} streaming={turn.phase === 'running'}/>
      </div></div>}
      {turn.phase !== 'end_turn' && <div className="worker-event" role="status">
        {workerStatus({ ...row, control: undefined, phase: turn.phase }, zh)}
      </div>}
    </div>)}
  </section>;
}

async function readTurn({ bridge, binding, row }: Props, id: string, previous?: Turn): Promise<Turn> {
  let events = previous?.events ?? [], cursor = previous?.page.cursor ?? 0;
  let page: WorkerTimelinePage;
  do {
    page = await bridge.workerTimeline(binding, row.taskId, row.attemptId, id, cursor);
    if (page.attemptId !== id || page.taskId !== row.taskId || page.more && page.cursor <= cursor)
      throw new Error('worker:stale');
    events = mergeWorkerPage(events, page);
    cursor = page.cursor;
  } while (page.more);
  if (!page.reading || page.reading.attemptId !== id) throw new Error('worker:stale');
  return { detail: page.reading, events, page };
}

export function ReplyDecision({ row, bridge, zh, author, callerAvatar }: { row: WorkerRow; bridge: WorkerBridge; zh: boolean; author?: WorkerTimelineEvent['identity']; callerAvatar?: string }) {
  const [detail, set] = useState<WorkerDetail>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let live = true;
    set(undefined); fail(false);
    void bridge.workerDetail(row.taskId, row.attemptId).then(d => { if (live) set(d); }, () => { if (live) fail(true); });
    return () => { live = false; };
  }, [bridge, row.taskId, row.attemptId, row.release, row.phase, row.decision, refresh]);
  const request = row.disposition;
  if (row.authorizationStale || (request !== 'retain' && request !== 'recycle')) return null;
  const current = detail?.attemptId === row.attemptId && !detail.authorizationStale && detail.disposition === request;
  const decision = row.decision ?? (current ? detail.decision : undefined);
  const retain = request === 'retain';
  if (decision) return <p className="worker-event" role="status">{decision === 'rejected' ? (zh ? '申请已拒绝' : 'Request declined')
    : retain ? (zh ? '已允许长期保留' : 'Retention approved') : (zh ? '本轮回答已回收' : 'Reply removed')}</p>;
  const reason = current ? approvalBlock(detail, zh) : undefined;
  const decide = async (approve: boolean) => {
    if (!current || busy || error || approve && reason) return;
    lock(true);
    try {
      await bridge.workerAction({ type: 'decide', taskId: row.taskId, attemptId: row.attemptId, request, approve });
      set(await bridge.workerDetail(row.taskId, row.attemptId));
    } catch { fail(true); } finally { lock(false); }
  };
  return <section className="worker-reply-decision">
    <strong><WorkerSignature name={author?.name ?? row.caller} preset={author?.preset ?? row.preset} avatar={author ? author.avatar : callerAvatar}/>{retain ? (zh ? ' 申请长期保留本轮公开回答' : ' requests retention of this public reply')
      : (zh ? ' 申请永久清除本轮公开回答' : ' requests permanent removal of this public reply')}</strong>
    <small>{retain ? (zh ? '原连接可用这份回答续派，不会保留运行进程。' : 'The original connection can resume with this reply. No process is kept.')
      : (zh ? '只清除这份回答，不影响工程文件。此操作不可撤销。' : 'Only this reply is removed, not project files. This cannot be undone.')}</small>
    {reason && <small role="status">{reason}</small>}
    {error ? <div role="alert">{zh ? '状态未确认。' : 'Status unconfirmed.'}<button onClick={() => reload(n => n + 1)}>{zh ? '重新核对' : 'Check again'}</button></div>
      : <div className="remote-form-actions"><button disabled={!current || busy} onClick={() => void decide(false)}>{zh ? '拒绝' : 'Decline'}</button>
        <button disabled={!current || busy || !!reason} onClick={() => void decide(true)}>{retain ? (zh ? '允许长期保留' : 'Allow retention') : (zh ? '确认清除回答' : 'Remove reply')}</button></div>}
  </section>;
}

export function WorkerNotice({ row, binding, bridge, zh, inspect }: Pick<Props, 'row' | 'binding' | 'bridge'> & {
  zh: boolean; inspect(): void;
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const hidden = row.dailyNotice === 'dismissed';
  const toggle = async () => {
    if (!row.dailyNotice || state === 'saving') return;
    setState('saving');
    try {
      await bridge.workerAction({ type: 'daily-notice', binding, taskId: row.taskId, attemptId: row.attemptId, dismissed: !hidden });
      setState('idle');
    } catch { setState('failed'); }
  };
  return <div className="worker-event worker-notice">
    <button type="button" className="worker-disclose" onClick={inspect}>
      {zh ? '查看未确认的执行记录' : 'Inspect unconfirmed execution'}</button>
    {row.dailyNotice && <button type="button" className="remote-text-action" disabled={state === 'saving'}
      data-tooltip={zh ? '仅影响日常列表，记录仍在「外部 Agent」中' : 'Only affects the daily list. History stays in External agents.'}
      onClick={() => void toggle()}>
      {hidden ? <Undo2 size={14}/> : <EyeOff size={14}/>}
      {hidden ? (zh ? '恢复到日常会话' : 'Restore to daily sessions') : (zh ? '从日常会话收起' : 'Hide from daily sessions')}
    </button>}
    {state === 'failed' && <span role="alert">{zh ? '未能更新显示状态，请重试。' : 'Display update failed. Try again.'}</span>}
  </div>;
}

export function WorkerConversation(props: Props) {
  const { row, bridge, binding, language, labels, close } = props;
  const native = props.native;
  const zh = language === 'zh';
  const [turns, setTurns] = useState<Turn[]>([]);
  const [saved] = useState(() => position(`${binding}:${row.taskId}`));
  const [depth, setDepth] = useState(saved.depth);
  const [end, setEnd] = useState(saved.end);
  const [failed, setFailed] = useState(false);
  const [epoch, invalidate] = useState(0);
  const [panel, setPanel] = useState<'rail' | 'controls'>();
  const [takeover, setTakeover] = useState<{ attempt: string; failed: boolean }>();
  useLayoutEffect(() => {
    if (props.tool) setPanel(undefined);
  }, [props.tool]);
  const rail = panel === 'rail', controls = panel === 'controls';
  const draft = useWorkerDraft();
  useLayoutEffect(() => {
    draft.setMessage('');
    draft.setSummary('');
  }, [row.attemptId, row.generation, row.control, epoch]);
  const [paused, setPaused] = useState(!saved.tail);
  const scroll = props.transcript;
  useLayoutEffect(() => {
    if (props.tool !== 'turns') return;
    props.navigation(turns.flatMap(({ events }, i) => {
      const request = events.find(e => e.kind === 'request');
      return request ? [{ index: i - turns.length, preview: request.text, timestamp: request.time }] : [];
    }));
  }, [props.navigation, props.tool, turns]);
  const follow = useRef(saved.tail);
  const restored = useRef(false);
  const prepend = useRef<{ id: string; offset: number } | undefined>(undefined);
  const intent = (value?: ScrollIntent) => {
    if (value === 'backward' || value === 'tail') {
      follow.current = value === 'tail';
      saved.tail = follow.current;
      setPaused(!follow.current);
    }
  };
  const { taskId, attemptId } = row;
  useEffect(() => {
    let disposed = false, timer: ReturnType<typeof setTimeout>, latest: Turn | undefined;
    let older: Turn[] = [];
    const refresh = async () => {
      try {
        latest = await readTurn(props, end ?? attemptId, latest);
        if (disposed) return;
        if (!older.length) {
          let id = latest.detail.history.previous;
          while (id && older.length + 1 < depth) {
            const turn = await readTurn(props, id);
            if (disposed) return;
            older.unshift(turn);
            id = turn.detail.history.previous;
          }
        }
        setTurns([...older, latest]);
        setFailed(false);
      } catch {
        if (disposed) return;
        setTurns([]); setFailed(true); latest = undefined; older = [];
      }
      timer = setTimeout(refresh, latest?.detail.phase === 'running' ? 350 : 1800);
    };
    const unsubscribe = bridge.onWorkerInvalidated?.(id => {
      if (id && id !== taskId) return;
      disposed = true; clearTimeout(timer); setTurns([]); invalidate(n => n + 1);
    });
    void refresh();
    return () => { disposed = true; clearTimeout(timer); unsubscribe?.(); };
  }, [bridge, binding, taskId, attemptId, depth, end, epoch]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !turns.length) return;
    if (!restored.current) {
      el.scrollTop = follow.current ? el.scrollHeight : saved.top;
      restored.current = true;
    } else if (prepend.current && turns[0].detail.attemptId !== prepend.current.id) {
      const target = el.querySelector(`[data-attempt="${prepend.current.id}"]`);
      if (target && !follow.current) el.scrollTop += target.getBoundingClientRect().top - prepend.current.offset;
      prepend.current = undefined;
    }
  }, [turns, saved]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const resize = new ResizeObserver(() => { if (follow.current) el.scrollTop = el.scrollHeight; });
    resize.observe(el.firstElementChild!);
    return () => resize.disconnect();
  }, []);
  const title = zh ? '任务详情' : 'Task details';
  const back = zh ? '返回' : 'Back';
  const latest = turns.at(-1);
  const author = latest?.detail.attemptId === attemptId ? latest.events[0]?.identity : undefined;
  const review = row.edit?.state === 'pending' || (!row.decision && ['retain', 'recycle'].includes(row.disposition ?? ''));
  const actionable = !row.authorizationStale && !end && !row.nativePhase && (review || !row.accepted && !row.disposition && row.phase !== 'unconfirmed'
    && (!row.control || row.control === 'local') && !['applying', 'unknown'].includes(row.edit?.state ?? ''));
  const direct = actionable && !review && !row.control && row.phase !== 'running';
  useLayoutEffect(() => {
    if (controls && (!actionable || direct)) setPanel(undefined);
  }, [controls, actionable, direct]);
  const taking = takeover?.attempt === attemptId && !takeover.failed;
  useLayoutEffect(() => {
    if (!taking || row.control !== 'local') return;
    setTakeover(undefined);
    scroll.current?.closest('.main-content')?.querySelector<HTMLElement>('.worker-native .composer-input')?.focus();
  }, [taking, row.control, scroll]);
  const openAction = () => {
    if (direct) {
      setPanel(undefined);
      setTakeover({ attempt: attemptId, failed: false });
      void bridge.workerAction({ type: 'takeover', taskId, attemptId, stop: false }).catch(() =>
        setTakeover(current => current?.attempt === attemptId ? { attempt: attemptId, failed: true } : current));
      return;
    }
    props.closeTool();
    setPanel(controls ? undefined : 'controls');
  };
  const jump = () => {
    if (end) {
      saved.end = undefined; setEnd(undefined);
      saved.depth = 4; setDepth(4);
    }
    intent('tail');
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  };
  useEffect(() => {
    if (!props.approvalVisit) return;
    jump();
    if (row.edit?.state === 'pending') setPanel('controls');
  }, [props.approvalVisit]);
  const actionLabel = direct ? (zh ? '本机接管' : 'Take control') : review ? (zh ? '核对申请' : 'Review request') : row.control === 'local'
    ? (zh ? '本机私聊' : 'Private chat') : (zh ? '接管与停止' : 'Task controls');
  const controller = row.control === 'local' ? (zh ? '你' : 'You') : author?.name ?? row.caller;
  const custom = !row.nativePhase && row.control !== 'local' && !!row.provider;
  const model = row.nativePhase ? native?.value?.model ?? 'DFSC' : custom
    ? [row.provider, row.model, row.effort].filter(Boolean).join(' · ') : row.privateModel ?? row.model;
  const mode = row.nativePhase ? (zh ? '原生编程' : 'Coding') : workerRole(row.worker, zh, row.directRepair);
  const status = workerStatus(row, zh);
  return <div className="worker-conversation">
    <section className="main-content" aria-label={zh ? '协作会话' : 'Collaborative conversation'}>
      {props.titleHost && createPortal(<div className="worker-top">
        <button className="icon-button" aria-label={back} data-tooltip={back} onClick={close}><ArrowLeft size={16}/></button>
        <div className="worker-title" data-tooltip={`${controller} → ${model} · ${mode} · ${status}`}>
          {row.control === 'local' ? <User size={16}/> : <WorkerMark preset={author?.preset ?? row.preset} avatar={author ? author.avatar : props.callerAvatar}/>}
          <bdi>{controller}</bdi>
          <span className="worker-title-model"><ArrowRight size={14}/>{!custom && (!row.nativePhase || native?.value?.selectedModel?.provider === 'step') &&
            <img className="worker-mark" src={stepfun} alt=""/>}<bdi>{model}</bdi></span>
          <span className="worker-title-mode">{mode}</span>
          <span className={row.phase === 'running' || native?.value?.busy ? 'worker-live' : ''}>{status}</span>
        </div>
        {actionable && <button className="icon-button" aria-label={actionLabel} data-tooltip={actionLabel} aria-expanded={direct ? undefined : controls}
          disabled={taking} onClick={openAction}>{review ? <ShieldCheck size={16}/>
            : row.control === 'local' ? <MessagesSquare size={16}/> : <Hand size={16}/>}</button>}
        <button className="icon-button" aria-label={title} data-tooltip={title} aria-expanded={rail}
          onClick={() => { props.closeTool(); setPanel(rail ? undefined : 'rail'); }}><PanelRight size={16}/></button>
      </div>, props.titleHost)}
      <CodingViewport>
        <div className="conversation" ref={scroll} id="worker-transcript" tabIndex={0}
          onWheel={e => { if (e.deltaY < 0) intent('backward'); }}
          onKeyDown={e => { if (e.target === e.currentTarget) intent(scrollKeyIntent(e.nativeEvent)); }}
          onScroll={e => {
            const el = e.currentTarget;
            if (!restored.current) return;
            if (el.scrollTop < saved.top && el.scrollHeight - el.scrollTop - el.clientHeight > 1) intent('backward');
            saved.top = el.scrollTop;
            if (el.scrollHeight - el.scrollTop - el.clientHeight <= 1) intent('tail');
          }}>
          <div className="messages">
            {failed && <p role="alert">{zh ? '暂时无法读取协作记录' : 'Conversation history unavailable'}</p>}
            {turns[0]?.detail.history.previous && <button className="worker-disclose" onClick={() => {
              const first = scroll.current?.querySelector('[data-attempt]');
              if (first) prepend.current = { id: turns[0].detail.attemptId, offset: first.getBoundingClientRect().top };
              intent('backward');
              // Keep at most twelve turns mounted and retain the overlapping anchor.
              if (depth >= 12) {
                saved.end = turns.at(-5)!.detail.attemptId; setEnd(saved.end);
                if (controls) setPanel(undefined);
              } else { saved.depth = depth + 4; setDepth(saved.depth); }
            }}>{zh ? '更早的轮次' : 'Earlier turns'}</button>}
            <BrowserConversation.Provider value={true}>
              {turns.map((turn, i) => <TranscriptTurn key={turn.detail.attemptId} index={i - turns.length} turn={turn} language={language}
                row={row} saved={saved} settings={props.settings} revision={props.revision} bridge={bridge} binding={binding}/>)}
              {!end && latest?.detail.attemptId === attemptId && latest.detail.control === 'local'
                && row.control === 'local' && row.nativePhase !== 'review' && row.generation && <PrivateTurns key={`${attemptId}:${row.generation}:${epoch}`}
                  bridge={bridge} row={row} language={language}/>}
              {!end && native?.value && <PrivateCoding {...props} value={native.value}/>}
            </BrowserConversation.Provider>
            {!end && latest?.detail.attemptId === attemptId && (row.disposition === 'retain' || row.disposition === 'recycle') &&
              <ReplyDecision key={`${binding}:${attemptId}:${row.disposition}`} {...{ row, bridge, zh, author }} callerAvatar={props.callerAvatar}/>}
            {!end && latest?.detail.attemptId === attemptId && row.edit?.state === 'pending' && actionable &&
              <button type="button" className="worker-disclose" onClick={() => { props.closeTool(); setPanel('controls'); }}>{actionLabel}</button>}
            {!end && latest?.detail.attemptId === attemptId && (row.phase === 'unconfirmed' || row.release === 'unknown') &&
              <WorkerNotice key={attemptId} {...{ row, binding, bridge, zh }} inspect={() => { props.closeTool(); setPanel('rail'); }}/>}
            {end && <button className="worker-disclose" onClick={jump}>{zh ? '回到最新轮次' : 'Jump to latest'}</button>}
          </div>
        </div>
        <ScrollThumb scrollId="worker-transcript" scrollRef={scroll} language={language} sessionId={taskId}
          onScrollIntent={intent} messageCount={turns.length}/>
        {(paused || end) && <button className="icon-button worker-tail" aria-label={zh ? '回到底部' : 'Jump to bottom'}
          onClick={jump}><ArrowDown size={16}/></button>}
      </CodingViewport>
      {direct && takeover?.attempt === attemptId && takeover.failed && <div className="composer-wrap" role="alert">
        {zh ? '接管未确认，请在任务详情中核对控制权。' : 'Takeover unconfirmed. Check control in task details.'}
      </div>}
      {!row.authorizationStale && !end && (row.control === 'local' || row.control === 'taking' || !row.control && !row.accepted && !row.disposition && row.phase !== 'unconfirmed') &&
        <NativeControls key={`${attemptId}:${row.nativePhase === 'review' ? row.generation : 'coding'}`} {...props} reading={native}/>}
      {!row.authorizationStale && !failed && !end && !row.nativePhase && (row.control === 'local' || row.control === 'converting') && row.generation &&
        <Conversion key={`conversion:${attemptId}`} {...{ row, turns, bridge, binding, zh }}/>}
    </section>
    {(rail || controls && actionable && !direct) && <WorkerInspector inline controls={controls && (review || row.control === 'local')}
      draft={draft} key={`${panel}:${attemptId}`} binding={binding} bridge={bridge} row={row} labels={labels} language={language} close={() => setPanel(undefined)}/>}
  </div>;
}

function Conversion({ row, turns, bridge, binding, zh }: Pick<Props, 'row' | 'bridge' | 'binding'> & { turns: Turn[]; zh: boolean }) {
  const [selected, select] = useState<string[]>();
  const [pending, busy] = useState(false);
  const [error, fail] = useState(false);
  const available = turns.filter(t => t.page.recorded && !t.page.recycled && !t.page.incomplete
    && t.detail.phase === 'end_turn' && t.events.some(e => e.kind === 'reply'));
  const retry = row.control === 'converting' && row.conversion;
  if (!available.length && !retry) return null;
  const ids = retry ? retry.selected : available.map(t => t.detail.attemptId).filter(id => selected?.includes(id));
  const transfer = async () => {
    busy(true); fail(false);
    try {
      await bridge.workerAction({ type: 'convert', taskId: row.taskId, attemptId: row.attemptId,
        binding, generation: row.generation!, selected: ids });
      select(undefined);
    } catch { fail(true); } finally { busy(false); }
  };
  return <div className="worker-transfer">
    {!selected && !retry ? <button onClick={() => select([])}>{zh ? '转为普通会话' : 'Transfer to regular chat'}</button> : <>
      <p>{zh ? '永久封闭原任务的外部写入。选中的公开问答将以普通历史格式保存在独立会话中，不带私聊、工具或目录授权。'
        : 'Permanently block external writes. Copy selected public turns to standard history in an independent chat without private messages, tools or directory access.'}</p>
      {!retry && available.map(({ detail: d, events }) => <label key={d.attemptId} className="checkbox">
        <input type="checkbox" checked={ids.includes(d.attemptId)} disabled={pending || ids.length >= 64 && !ids.includes(d.attemptId)}
          onChange={e => select(e.target.checked ? [...ids, d.attemptId] : ids.filter(id => id !== d.attemptId))}/>
        <bdi>{d.history.position} · {events[0]?.text.slice(0, 64)}</bdi>
      </label>)}
      {!retry && <button disabled={pending} onClick={() => select(undefined)}>{zh ? '取消' : 'Cancel'}</button>}
      <button disabled={pending || !ids.length} onClick={() => void transfer()}>{retry
        ? (zh ? '核对并完成转入' : 'Reconcile transfer') : (zh ? '确认单向转入' : 'Confirm one-way transfer')}</button>
    </>}
    {error && <p role="alert">{zh ? '转入未确认，请核对当前状态。' : 'Transfer unconfirmed. Check current status.'}</p>}
  </div>;
}
