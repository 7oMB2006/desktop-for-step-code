import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ChevronsRight, Folder, FolderSearch, Hand, Info, Send, Square, Undo2, X } from 'lucide-react';
import type { WorkerAction, WorkerBridge, WorkerCheckoutReport, WorkerDetail, WorkerEvidence, WorkerIndex, WorkerRow, WorkerSource, WorkerUsageGap } from './worker-management';
import { approvalBlock, awaitsDecision, needsReview, projectWorkerRows, workerContext, workerRole, workerTitle } from './worker-sidebar';
import { WorkerMark } from './WorkerIdentity';
import { SessionSearchText } from './SessionSearchText';
import { DisclosureSelect } from './DisclosureSelect';
import type { SessionLabel } from './session-labels';
import { ScrollThumb } from './ConversationScrollThumb';
import { FilePreview } from './TurnChanges';
import { parseToolPatch } from './turn-changes';
import './worker-sidebar.css';

type Language = 'zh' | 'en';
export function WorkerTip({ label, text }: { label: string; text: string }) {
  return <button type="button" className="icon-button worker-tip" aria-label={label} aria-description={text}
    data-tooltip={text}><Info size={13}/></button>;
}

function WorkerUsage({ evidence, zh }: { evidence: WorkerEvidence; zh: boolean }) {
  const { reported, requests, inputTokens, outputTokens, usageGaps } = evidence;
  const known = reported > 0 && inputTokens !== undefined && outputTokens !== undefined
    ? zh ? `输入 ${inputTokens} · 输出 ${outputTokens} tokens` : `Input ${inputTokens} · Output ${outputTokens} tokens` : undefined;
  const labels: Record<WorkerUsageGap, string> = zh
    ? { missing: '未返回用量', zero: '仅返回全零', invalid: '格式异常', ambiguous: '回报重复或冲突', unsettled: '统计未完成' }
    : { missing: 'No usage returned', zero: 'Only zeros', invalid: 'Invalid format', ambiguous: 'Duplicate or conflicting reports', unsettled: 'Unsettled' };
  const reasons = (Object.keys(labels) as WorkerUsageGap[]).flatMap(k =>
    usageGaps?.[k] ? [`${labels[k]} × ${usageGaps[k]}`] : []);
  if (known) reasons.push((zh ? '已回报部分：' : 'Reported only: ') + known);
  reasons.push(zh ? '缺少用量回报不代表免费。' : 'Missing usage does not imply a free request.');
  return <p className="worker-usage">{zh ? '用量回报' : 'Usage reports'} {reported}/{requests} · {reported === requests && known ? known :
    <span>{zh ? '总量未知' : 'Total unknown'}
      <WorkerTip label={zh ? '用量回报详情' : 'Usage report details'} text={reasons.join('\n')}/>
    </span>}</p>;
}

function CheckoutInspection({ bridge, row, zh }: { bridge: WorkerBridge; row: WorkerRow; zh: boolean }) {
  const [report, setReport] = useState<WorkerCheckoutReport | 'pending' | 'failed'>();
  const inspect = async () => {
    setReport('pending');
    try { setReport(await bridge.workerCheckout(row.taskId, row.attemptId)); }
    catch { setReport('failed'); }
  };
  const findings = report && typeof report === 'object' && report.state === 'observed' ? [
    report.tracked && (zh ? '有已跟踪改动' : 'Tracked changes'),
    report.untracked && (zh ? '有未跟踪文件' : 'Untracked files'),
    report.ignored && (zh ? '有忽略文件' : 'Ignored files'),
    report.headChanged && (zh ? 'HEAD 已变化' : 'HEAD changed'),
    report.beyondBase && (zh ? '有基线外提交' : 'Commits beyond baseline'),
    report.sharedTip && (zh ? '其他引用包含当前提交' : 'Other refs contain HEAD'),
  ].filter(Boolean) : [];
  return <div className="worker-private">
    <button disabled={report === 'pending'} onClick={() => void inspect()}>
      <FolderSearch size={14}/>{report === 'pending' ? (zh ? '核查中' : 'Checking') : (zh ? '核查工作树' : 'Check worktree')}
    </button>
    <p role="status">{report === 'failed' ? (zh ? '暂时无法核查' : 'Check unavailable')
      : report && typeof report === 'object' && <>
        {new Date(report.checkedAt).toLocaleTimeString()}{' · '}
        {report.state === 'observed' ? findings.join(' · ') || (zh ? '未发现改动' : 'No changes detected')
          : zh ? ({ binding: '目录绑定无法确认', git: 'Git 状态无法确认', changed: '核查期间状态变化或无法复核' })[report.state]
            : ({ binding: 'Unverified directory binding', git: 'Unknown Git status', changed: 'Recheck failed or state changed' })[report.state]}
      </>}</p>
  </div>;
}
const empty: WorkerIndex = { enabled: false, summaries: true, rows: [] };
export function useWorkerIndex(bridge?: WorkerBridge) {
  const [index, setIndex] = useState(empty);
  useEffect(() => {
    if (!bridge?.workerIndex) return;
    let timer: ReturnType<typeof setTimeout>, stopped = false, version: string | undefined, enabled = false;
    let epoch = 0;
    const refresh = async () => {
      const ticket = ++epoch;
      const next = await bridge.workerIndex(version).catch(() => ({ ...empty, version: undefined }));
      if (stopped || ticket !== epoch) return;
      if (next) { version = next.version; enabled = next.enabled; setIndex(next); }
      timer = setTimeout(refresh, enabled ? 1500 : 5000);
    };
    const unsubscribe = bridge.onWorkerInvalidated?.(() => { clearTimeout(timer); void refresh(); });
    void refresh();
    return () => { stopped = true; clearTimeout(timer); unsubscribe?.(); };
  }, [bridge]);
  return index;
}

export function workerStatus(row: WorkerRow, zh: boolean) {
  if (row.authorizationStale) return needsReview(row) ? (zh ? '授权已变更 · 待核对' : 'Access changed · Check status')
    : (zh ? '授权已变更 · 只读' : 'Access changed · Read only');
  if (row.nativePhase) return ({
    reserved: zh ? '正在启动' : 'Starting', active: zh ? '本机控制' : 'Local control',
    draining: zh ? '正在停止' : 'Stopping', review: zh ? '待核对交还' : 'Review return',
    unconfirmed: zh ? '控制权冻结' : 'Control frozen',
  })[row.nativePhase];
  if (row.control) return ({
    taking: zh ? '接管中' : 'Taking control', local: zh ? '本机接管' : 'Local control',
    returning: zh ? '交还中' : 'Returning', returned: zh ? '已交还' : 'Returned',
    frozen: zh ? '控制权冻结' : 'Control frozen',
    converting: zh ? '转入待核对' : 'Transfer pending', converted: zh ? '已转普通会话' : 'Transferred',
  })[row.control];
  if (row.stopping) return zh ? '停止中' : 'Stopping';
  if (awaitsDecision(row)) return zh ? '待审批' : 'Awaiting approval';
  if (row.edit?.state === 'applying') return zh ? '正在应用修复' : 'Applying repair';
  if (row.edit?.state === 'unknown') return zh ? '修复写入未确认' : 'Repair write unconfirmed';
  if (row.phase === 'unconfirmed') return zh ? '结果未确认' : 'Result unconfirmed';
  if (row.release === 'unknown') return zh ? '释放未确认' : 'Release unconfirmed';
  if (row.accepted && row.release === 'confirmed') return zh ? '已验收 · 已释放' : 'Accepted · Released';
  if (row.accepted) return zh ? '已验收' : 'Accepted';
  return ({ running: zh ? '运行中' : 'Running', cancelled: zh ? '已停止' : 'Stopped',
      end_turn: zh ? '待验收' : 'Awaiting acceptance', max_tokens: zh ? '达到上限' : 'Limit reached',
    unconfirmed: zh ? '结果不明' : 'Unconfirmed' })[row.phase];
}

export function useWorkerDraft() {
  const [message, setMessage] = useState('');
  const [summary, setSummary] = useState('');
  return { message, setMessage, summary, setSummary };
}

export function WorkerInspector({ bridge, row, language, close, labels, initialAttempt, inline, controls, binding, draft }: {
  draft?: ReturnType<typeof useWorkerDraft>;
  controls?: boolean; binding?: string;
  inline?: boolean;
  initialAttempt?: string;
  labels?: SessionLabel[];
  bridge: WorkerBridge; row: WorkerRow; language: Language; close(): void;
}) {
  const zh = language === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<WorkerDetail>();
  const [view, setView] = useState(initialAttempt ?? row.attemptId);
  const current = !row.authorizationStale && !detail?.authorizationStale && detail?.attemptId === row.attemptId && view === row.attemptId;
  const evidence = detail?.evidence;
  const proposal = detail?.edit;
  const changes = useMemo(() => {
    if (!proposal) return;
    const patches = detail?.patches ?? [{ path: proposal.path, patch: detail?.patch }];
    const paths = proposal.paths ?? [proposal.path];
    if (!patches.length || paths.length !== patches.length) return;
    const files = [];
    for (const [i, { path, patch }] of patches.entries()) {
      const change = parseToolPatch(patch, `${proposal.digest}:${i}`);
      if (!change || paths[i] !== path) return;
      files.push({ path, edits: [change], added: change.added, removed: change.removed });
    }
    return files;
  }, [detail?.patch, detail?.patches, proposal]);
  const editing = proposal && ['pending', 'applying', 'unknown'].includes(proposal.state);
  const [unavailable, setUnavailable] = useState(false);
  const [stop, setStop] = useState<'pending' | 'error'>();
  const [labelState, setLabelState] = useState<'pending' | 'error'>();
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const ownDraft = useWorkerDraft();
  const { message, setMessage, summary, setSummary } = draft ?? ownDraft;
  const [failure, setFailure] = useState(false);
  const [clearing, setClearing] = useState(false);
  const local = current && detail?.control === 'local' && !detail.nativePhase;
  const request = detail?.disposition === 'retain' || detail?.disposition === 'recycle' ? detail.disposition : undefined;
  const privateRunning = detail?.privateTurns?.some(t => t.phase === 'running');
  const ref = { taskId: row.taskId, attemptId: row.attemptId };
  const act = async (action: WorkerAction) => {
    if (!current) return;
    setPending(true); setFailure(false);
    try {
      await bridge.workerAction(action);
      if (action.type === 'private') setMessage('');
      if (action.type === 'handback') { setConfirm(false); setSummary(''); setMessage(''); }
      setDetail(await bridge.workerDetail(row.taskId, row.attemptId));
    } catch { setFailure(true); }
    finally { setPending(false); }
  };
  const clear = async () => {
    if (!binding || pending || detail?.attemptId !== view) return;
    setPending(true); setFailure(false);
    try {
      await bridge.workerAction({ type: 'clear-timeline', ...ref, viewAttempt: view, binding });
      setClearing(false);
      setDetail(await bridge.workerDetail(row.taskId, row.attemptId, view));
    } catch { setFailure(true); } finally { setPending(false); }
  };
  useLayoutEffect(() => {
    if (inline) return;
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, [inline]);
  useEffect(() => {
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    let epoch = 0;
    const refresh = async () => {
      const ticket = ++epoch;
      const next = await bridge.workerDetail(row.taskId, row.attemptId, view).catch(() => undefined);
      if (disposed || ticket !== epoch) return;
      setDetail(next);
      setUnavailable(!next);
      if (next) timer = setTimeout(refresh, next.phase === 'running' || next.control === 'local' ? 750 : 2500);
    };
    const unsubscribe = bridge.onWorkerInvalidated?.(id => {
      if (id && id !== row.taskId) return;
      clearTimeout(timer); setDetail(undefined); void refresh();
    });
    void refresh();
    return () => { disposed = true; clearTimeout(timer); unsubscribe?.(); };
  }, [bridge, row.taskId, row.attemptId, view]);
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [detail?.attemptId]);
  const navigate = (target: string | undefined, label: string, icon: React.ReactNode) =>
    <button className="icon-button" aria-label={label} data-tooltip={label}
      disabled={!target || pending || confirm || labelState === 'pending' || detail?.attemptId !== view}
      onClick={() => { if (target) { setClearing(false); setView(target); setFailure(false); setLabelState(undefined); } }}>{icon}</button>;
  const content = <>
    <header className={inline ? 'right-panel-header' : undefined}><h2 id="worker-title">{controls
      ? row.control === 'local' ? (zh ? '本机私聊' : 'Private chat') : (zh ? '核对申请' : 'Review request')
      : `${zh ? '外部任务' : 'External task'} · ${row.taskId.slice(0, 8)}`}</h2>
      <button className="icon-button" aria-label={controls ? (zh ? '关闭操作' : 'Close actions') : (zh ? '关闭任务详情' : 'Close task details')} onClick={close}><X size={16}/></button></header>
    {unavailable && <p role="alert">{zh ? '任务或授权已变化，请重新打开。' : 'Task or access changed. Reopen the task.'}</p>}
    {!controls && detail && detail.history.total > 1 && <nav className="worker-attempts" aria-label={zh ? '轮次记录' : 'Attempt history'}>
      {navigate(detail.history.previous, zh ? '上一轮' : 'Previous attempt', <ChevronLeft size={15}/>)}
      <span role="status">{detail.history.position} / {detail.history.total} · {detail.attemptId !== view
        ? (zh ? '读取中' : 'Loading') : current ? (zh ? '最新轮次' : 'Latest') : (zh ? '历史只读' : 'Read only')}</span>
      {navigate(detail.history.next, zh ? '下一轮' : 'Next attempt', <ChevronRight size={15}/>)}
      {navigate(detail.history.next && row.attemptId, zh ? '回到最新轮次' : 'Jump to latest', <ChevronsRight size={15}/>)}
    </nav>}
    {detail && <div className="workbench-scroll-frame">
      <div className="workbench-scroll" id="worker-detail-scroll" ref={scroll}><div className="worker-content">
        {!controls && <><strong>{detail.caller} · {workerRole(detail.worker, zh, detail.directRepair)} · {detail.model}</strong>
        <p>{detail.project} · {detail.cwd}</p>
        {detail.branch && <p>{detail.branch} · {detail.base}</p>}
        <p>{new Date(detail.createdAt).toLocaleString()} · {workerStatus(detail, zh)}</p>
        <p>{zh ? '轮次' : 'Attempt'} · {detail.attemptId}</p>
        {current && labels && <label>{zh ? '任务标签' : 'Task label'}
          <DisclosureSelect value={detail.label ?? ''} disabled={labelState === 'pending'} onChange={event => {
            const label = event.target.value;
            setLabelState('pending');
            void bridge.workerAction({ type: 'label', taskId: row.taskId, attemptId: row.attemptId, label })
              .then(() => { setDetail(d => d && { ...d, label }); setLabelState(undefined); }, () => setLabelState('error'));
          }}>
            <option value="">{zh ? '无标签' : 'No label'}</option>
            {labels.map(label => <option key={label.id} value={label.id}>{label[language]}</option>)}
          </DisclosureSelect></label>}
        {labelState === 'error' && <p role="alert">{zh ? '标签未保存' : 'Label not saved'}</p>}
        {detail.disposition && <p>{zh ? ({ hibernate: '休眠', archive: '归档', retain: '申请保留', recycle: '申请回收' })[detail.disposition] : detail.disposition}
          {' · '}{zh ? ({ pending: '释放中', confirmed: '已释放', unknown: '释放未确认' })[detail.release ?? 'unknown'] : detail.release}</p>}
        {detail.retained && <p>{zh ? '长期保留 · 受原连接授权限制' : 'Retained for the original connection'}</p>}
        {detail.decision === 'rejected' && <p>{zh ? '已拒绝申请' : 'Request declined'}</p>}
        {request === 'recycle' && detail.decision === 'approved' && <p>{zh ? '本轮回答已回收' : 'Reply removed'}</p>}
        {current && (detail.recycleAfter || detail.cleanup) && <div className="worker-private">
          <p>{detail.cleanup ? detail.cleanup.purgeAt ? (zh ? '最早清除会话时间' : 'Earliest history removal')
            : (zh ? '移入回收站' : 'Move to Trash') : (zh ? '最早回收回答时间' : 'Earliest reply removal')}
            {' · '}{new Date(detail.cleanup?.purgeAt ?? detail.cleanup?.trashAt ?? detail.recycleAfter!).toLocaleString()}</p>
          <button disabled={pending} onClick={() => void act({ ...ref, type: 'protect-reply' })}>
            <Undo2 size={14}/>{detail.cleanup?.purgeAt ? (zh ? '恢复并保留' : 'Restore and keep') : zh ? '取消自动回收' : 'Cancel automatic removal'}</button>
        </div>}
        {binding && detail.canClearTimeline && detail.attemptId === view && <div className="worker-private">
          {clearing ? <>
            <p>{zh ? '永久清除此轮派工正文、署名、流式副本及过程记录。单独的公开回答、私聊、审批材料和项目文件仍保留。'
              : 'Remove this request, signature, streamed copies and events permanently. Keep the separate reply, private chat, review material and files.'}</p>
            <button disabled={pending} onClick={() => setClearing(false)}>{zh ? '取消' : 'Cancel'}</button>
            <button className="remote-danger" disabled={pending} onClick={() => void clear()}>{zh ? '确认清除时间线' : 'Confirm removal'}</button>
          </> : <button disabled={pending} onClick={() => setClearing(true)}>{zh ? '清除此轮时间线' : 'Remove turn timeline'}</button>}
        </div>}
        </>}
        {current && request && !detail.decision && <p>{request === 'retain'
          ? (zh ? '允许原连接以后带本轮公开回答继续任务。不保留运行进程。' : 'Allow the original connection to resume with this public reply, without keeping a process alive.')
          : (zh ? '仅清除百工账本中本轮回答，不可撤销。保留请求记录、用量和工程文件。' : 'Permanently remove only this reply from the worker journal. Keep receipts, usage and project files.')}</p>}
        {proposal && <>
          <strong>{workerRole('repair', zh, detail.directRepair)} · <bdi>{proposal.paths?.join(', ') ?? proposal.path}</bdi></strong>
          {detail.directRepair && <p><bdi>{detail.cwd}</bdi></p>}
          {proposal.paths && <p>{zh ? '整组审批，逐文件写入。中断时可能只写入部分文件。' : 'Reviewed together, written individually. Interruption can leave partial changes.'}</p>}
          <p role="status">{zh ? ({ pending: detail.callerReview
            ? `等待 ${detail.caller} 或本机核对，尚未写入` : '等待本机核对，尚未写入', applying: '正在应用修复', applied: detail.directRepair ? '已写入原项目并回读确认' : '已写入隔离工作树并回读确认',
            rejected: '已拒绝修复', stale: '原文件或授权已变化，未写入', unknown: '写入未确认，请人工核对文件' })[proposal.state]
            : proposal.state === 'pending' ? (detail.callerReview ? `Awaiting ${detail.caller} or local review` : 'Awaiting local review') : proposal.state}</p>
          {!current && proposal.paths ? null : !current ? <>
            <p>{zh ? '修复前' : 'Before'} SHA-256 · <code>{proposal.before}</code></p>
            <p>{zh ? '提案' : 'Proposed'} SHA-256 · <code>{proposal.after}</code></p>
          </> : changes ? changes.map(file => <FilePreview key={file.path} file={file}
            language={language} onError={() => setFailure(true)}/>) : <p>{zh ? '差异不可用' : 'Diff unavailable'}</p>}
        </>}
        {!controls && <>{detail.tools.map(tool => <p key={tool.id}>{zh ? (tool.action === 'search' ? '搜索文件' : tool.action === 'cases' ? '函数回归' : tool.action === 'propose' ? '提出修复' : tool.action === 'check' ? '语法检查' : tool.action === 'read' ? '读取文件' : '列出目录') : tool.action}
          {' · '}{zh ? (tool.status === 'completed' ? '完成' : tool.status === 'failed' ? '失败' : '执行中') : tool.status}</p>)}
        {evidence && <>
          <strong>{zh ? '宿主记录' : 'Host observations'} · {detail.worker === 'repair'
            ? workerRole(detail.worker, zh, detail.directRepair) : zh ? '受限只读' : 'Restricted read'}</strong>
          {evidence.cases?.map((run, i) => <div key={i}>
            <p><bdi dir="ltr">{run.path}</bdi> · {run.engine} · {zh ? '函数用例通过' : 'Function cases passed'} {run.total - run.failed.length}/{run.total}</p>
            {!!run.failed.length && <p>{zh ? '失败编号' : 'Failed cases'} · {run.failed.join(', ')}</p>}
            <p>{zh ? '源码' : 'Source'} SHA-256 · <code>{run.sha256}</code></p>
            <p>{zh ? '用例' : 'Cases'} SHA-256 · <code>{run.casesSha256}</code></p>
          </div>)}
          {evidence.checks?.map((check, i) => <div key={i}>
            <p><bdi dir="ltr">{check.path}{check.line && `:${check.line}`}</bdi>{' · '}
              {zh ? (check.exitCode ? '语法错误' : '语法通过') : (check.exitCode ? 'Syntax error' : 'Syntax OK')}</p>
            <p><code>{check.command}</code> · {zh ? '退出码' : 'Exit'} {check.exitCode}</p>
            <p>SHA-256 · <code>{check.sha256}</code></p>
          </div>)}
          {!!evidence.searches && <p>{zh ? '搜索文件' : 'File searches'} · {evidence.searches}</p>}
          <p>{zh ? `读取 ${evidence.reads} · 列目录 ${evidence.lists} · 工具失败 ${evidence.failedTools}`
            : `Reads ${evidence.reads} · Listings ${evidence.lists} · Tool failures ${evidence.failedTools}`} · {(evidence.elapsedMs / 1000).toFixed(1)} s</p>
          <WorkerUsage evidence={evidence} zh={zh}/>
        </>}
        <strong>{zh ? '模型回答' : 'Model reply'}</strong>
        <div className="worker-answer">{detail.summary || (detail.phase === 'running'
          ? (zh ? '等待回答' : 'Waiting for a reply') : (zh ? '回答不可用' : 'Answer unavailable'))}</div>
        {detail.truncated && <p>{zh ? '回答已截断' : 'Answer truncated'}</p>}
        {current && <strong>{zh ? '资源与保留原因' : 'Resources and retention'}</strong>}
        {detail.resources.map(resource => <p key={resource.id}>
          {zh ? ({ reply: '加密回答', workspace: '工作目录', runtime: '运行进程', edit: '修复材料',
            local: '本机私聊', handoff: '交还摘要', native: '本机编程恢复记录' })[resource.kind]
            : ({ edit: 'Repair material', local: 'Private turns', handoff: 'Handoff summary', native: 'Local coding checkpoint' } as Record<string, string>)[resource.kind] ?? resource.kind}
          {' · '}{zh ? ({ working: '使用中', external: '外部所有，不删除', protected: '保留', review: '待核对',
            unconfirmed: '状态待确认', retained: '长期保留', released: '已释放', recycled: '已清除' })[resource.reason] : resource.reason}
          {resource.kind !== 'runtime' && resource.reason !== 'recycled' && ` · ${resource.bytes === undefined
            ? (zh ? '大小未知' : 'Size unknown') : `${resource.bytes} B`}`}
          {resource.reviewAt && ` · ${zh ? '到期复核' : 'Review on'} ${new Date(resource.reviewAt).toLocaleString()}`}
        </p>)}
        {current && detail.branch && <CheckoutInspection key={detail.attemptId} bridge={bridge} row={detail} zh={zh}/>}
        </>}
        {local && <div className="worker-private">
          <strong>{zh ? '本机私有分支' : 'Private local branch'}</strong>
          {!inline && detail.privateTurns?.map((turn, i) => <div key={i}>
            <p>{turn.prompt}</p><div>{turn.reply}</div>
            {turn.phase !== 'end_turn' && <p>{workerStatus({ ...detail, control: undefined, phase: turn.phase }, zh)}</p>}
          </div>)}
          {confirm ? <>
            <p>{zh ? `交还后，${detail.caller} 可重新读取此目录和其中的最新改动。仅共享下方摘要，不共享本机对话。`
              : `${detail.caller} can read this directory and recent changes again. Only the summary below is shared, not private messages.`}</p>
            <p>{detail.cwd}</p>
            <textarea aria-label={zh ? '交接摘要' : 'Handoff summary'} placeholder={zh ? '交接摘要（可留空）' : 'Optional handoff summary'}
              value={summary} maxLength={2000} disabled={pending} onChange={e => setSummary(e.target.value)}/>
          </> : <>
            <p>{zh ? '只读追问将发送给模型服务，可能产生费用。' : 'Read-only questions go to the model provider and may incur charges.'}</p>
            <textarea aria-label={zh ? '本机追问' : 'Private question'} value={message} disabled={pending || privateRunning}
              maxLength={4000} onChange={e => setMessage(e.target.value)}/>
          </>}
        </div>}
      </div></div>
      <ScrollThumb scrollRef={scroll} language={language} compact contentSelector=".worker-content"
        scrollId="worker-detail-scroll" messageCount={detail.tools.length} label={zh ? '任务详情' : 'Task details'}/>
    </div>}
    {stop === 'error' && <p role="alert">{zh ? '停止未确认' : 'Stop unconfirmed'}</p>}
    {failure && <p role="alert">{zh ? '操作未确认，请核对控制权和授权。' : 'Action unconfirmed. Check control and access.'}</p>}
    {current && detail && request && !detail.decision && <footer>
      {approvalBlock(detail, zh) && <small>{approvalBlock(detail, zh)}</small>}
      <button disabled={pending} onClick={() => void act({ ...ref, type: 'decide', request, approve: false })}>{zh ? '拒绝申请' : 'Decline'}</button>
      <button disabled={pending || !!approvalBlock(detail, zh)}
        onClick={() => void act({ ...ref, type: 'decide', request, approve: true })}>
        {request === 'retain' ? (zh ? '允许长期保留' : 'Allow retention') : (zh ? '确认清除本轮回答' : 'Remove this reply')}</button>
    </footer>}
    {current && proposal?.state === 'pending' && <footer>
      <button disabled={pending} onClick={() => void act({ ...ref, type: 'edit', digest: proposal.digest, approve: false })}>
        {zh ? '拒绝修复' : 'Reject repair'}</button>
      <button disabled={pending || !changes} onClick={() => void act({ ...ref, type: 'edit', digest: proposal.digest, approve: true })}>
        {detail?.directRepair ? (zh ? '应用到原项目' : 'Apply to original project') : (zh ? '应用到隔离工作树' : 'Apply to isolated worktree')}</button>
    </footer>}
    {current && detail && !editing && !detail.accepted && !detail.disposition && detail.phase !== 'unconfirmed' && <footer>
      {!detail.control && <>
        <button disabled={pending} onClick={() => void act({ ...ref, type: 'takeover', stop: false })}><Hand size={14}/>
          {detail.phase === 'running' ? (zh ? '结束后接管' : 'Take over after turn') : (zh ? '本机接管' : 'Take control')}</button>
        {detail.phase === 'running' && <button disabled={pending} onClick={() => void act({ ...ref, type: 'takeover', stop: true })}>
          <Hand size={14}/>{zh ? '停止并接管' : 'Stop and take control'}</button>}
      </>}
      {local && detail.generation && (confirm ? <>
        <button disabled={pending} onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
        <button disabled={pending} onClick={() => void act({ ...ref, type: 'handback', generation: detail.generation!, summary })}>
          <Undo2 size={14}/>{zh ? '确认交还' : 'Confirm return'}</button>
      </> : <>
        <button disabled={pending || privateRunning} onClick={() => setConfirm(true)}><Undo2 size={14}/>{zh ? '交还' : 'Return control'}</button>
        {privateRunning ? <button onClick={() => void bridge.workerAction({ ...ref, type: 'stop-private', generation: detail.generation! })
          .catch(() => setFailure(true))}><Square size={14}/>{zh ? '停止追问' : 'Stop question'}</button>
          : <button disabled={pending || !message.trim() || (detail.privateTurns?.length ?? 0) >= 4}
            onClick={() => void act({ ...ref, type: 'private', generation: detail.generation!, message })}>
            <Send size={14}/>{zh ? '发送追问' : 'Ask privately'}</button>}
      </>)}
      {detail.phase === 'running' && <button disabled={detail.stopping || stop === 'pending'} onClick={() => {
      setStop('pending');
      void bridge.workerAction({ type: 'stop', taskId: row.taskId, attemptId: row.attemptId }).catch(() => setStop('error'));
    }}><Square size={14}/>{stop === 'pending' || detail.stopping ? (zh ? '停止中' : 'Stopping') : (zh ? '停止任务' : 'Stop task')}</button>}
    </footer>}
  </>;
  if (inline) return <aside className="worker-inspector worker-rail" aria-labelledby="worker-title"
    onKeyDown={event => { if (event.key === 'Escape' && !confirm) close(); }}>{content}</aside>;
  return createPortal(<dialog ref={dialog} className="pc-dialog worker-inspector" aria-labelledby="worker-title"
    onCancel={event => { event.preventDefault(); close(); }}>{content}</dialog>, document.body);
}

export function WorkerSidebar({ index, source, onSource, language, query, label, review, selected, open }: {
  review(kind: 'access' | 'profiles'): void;
  selected?: string; open(taskId: string, approval?: boolean): void;
  index: WorkerIndex; source: WorkerSource; onSource(value: WorkerSource): void;
  language: Language; query: string; label: string;
}) {
  const zh = language === 'zh', daily = source === 'daily';
  const [limit, setLimit] = useState(25);
  useEffect(() => setLimit(25), [source, query, label]);
  const { rows, running, pending } = useMemo(() => projectWorkerRows(index, source, query, label), [index, source, query, label]);
  const groups = new Map<string, WorkerRow[]>();
  const titleCounts = new Map<string, number>();
  for (const row of rows.slice(0, limit)) {
    const text = workerTitle(row, zh);
    titleCounts.set(text, (titleCounts.get(text) ?? 0) + 1);
    const key = daily ? '' : row.cwd;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const title = zh ? '外部 Agent' : 'External agents';
  const runningText = zh ? `${running} 运行中` : `${running} running`;
  const pendingText = zh ? `${pending} 项待审批` : `${pending} awaiting approval`;
  const heading = [title, running && runningText, pending && pendingText].filter(Boolean).join(' · ');
  const show = !daily || rows.length > 0 || pending > 0 || !!index.pendingProfiles || !!index.pendingAccess;
  return <>
    {show && <section className="workspace-group worker-group" aria-label={title}>
      <div className="workspace-heading"><button className="workspace-toggle" onClick={() => onSource(daily ? 'external' : 'daily')}
        aria-label={daily ? heading : (zh ? '返回日常会话' : 'Back to daily sessions')}>
        <i className="worker-group-mark" aria-hidden="true"/>
        <span className="worker-group-heading">{title}
          {daily ? <span className="worker-counts">
            {running > 0 && <span><i aria-hidden="true"/>{runningText}</span>}
          </span> : <small>{zh ? `${rows.length} 个任务` : `${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}`}</small>}
        </span>{!daily && <X size={13}/>}</button>
        {daily && pending > 0 && <button className="worker-count-pending worker-review-link" onClick={() => {
          const task = index.rows.find(awaitsDecision);
          if (task) open(task.taskId, true);
        }}>{pendingText}</button>}</div>
      {!!index.pendingAccess && <div className="session-row"><button onClick={() => review('access')}>
        <i className="session-activity waiting" aria-hidden="true"/>
        <span>{zh ? `目录待审批 · ${index.pendingAccess}` : `Directory requests · ${index.pendingAccess}`}</span>
      </button></div>}
      {!!index.pendingProfiles && <div className="session-row"><button onClick={() => review('profiles')}>
        <i className="session-activity waiting" aria-hidden="true"/>
        <span>{zh ? `模板待审批 · ${index.pendingProfiles}` : `Profile requests · ${index.pendingProfiles}`}</span>
      </button></div>}
      {[...groups].map(([cwd, entries]) => <div key={cwd} className="workspace-sessions">
        {cwd && <div className="worker-project" title={cwd}><Folder size={13}/><span>{entries[0].branch
          ? `${entries[0].project} · ${zh ? '隔离工作树' : 'Worktree'}` : cwd.split(/[\\/]/u).pop()}</span></div>}
        {entries.map(row => {
          const text = workerTitle(row, zh);
          const context = row.title || row.topic ? ` · ${workerContext(row, zh)}` : '';
          const description = `${text}${context} · ${workerStatus(row, zh)} · ${new Date(row.createdAt).toLocaleString()} · ${row.taskId.slice(0, 8)}`;
          const activity = awaitsDecision(row) ? 'waiting' : needsReview(row) ? 'idle' : row.phase === 'running' ? 'running' : row.phase === 'cancelled' ? 'interrupted' : 'idle';
          return <div className="session-row" key={row.taskId} data-worker-task={row.taskId}><button onClick={() => open(row.taskId)}
            aria-current={selected === row.taskId ? 'page' : undefined}
            data-tooltip={description} aria-label={description}>
            <i className="worker-caller-mark" aria-hidden="true">
              <WorkerMark preset={row.preset} avatar={row.avatarKey ? index.avatars?.[row.avatarKey] : undefined}/>
              {activity !== 'idle' && <i className={`session-activity ${activity}`}/>}
            </i>
            <span className={activity === 'running' ? 'worker-live' : ''}><SessionSearchText text={text} query={query}/></span>
            {(titleCounts.get(text) ?? 0) > 1 && <small className="worker-task-ref">#{row.taskId.slice(0, 6)}</small>}
          </button></div>;
        })}
      </div>)}
      {rows.length > limit && <button className="session-page" onClick={() => setLimit(limit + 25)}>{zh ? '展开显示' : 'Show more'}</button>}
      {!daily && !rows.length && <span className="workspace-empty">{zh ? '暂无匹配的任务' : 'No matching tasks'}</span>}
    </section>}
  </>;
}
