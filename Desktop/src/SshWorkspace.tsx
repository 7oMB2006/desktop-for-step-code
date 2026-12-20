import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ComponentPropsWithoutRef } from 'react';
import { AlertCircle, ArrowLeft, ClipboardCheck, Folder, FolderOpen, Globe, Pencil, Plug, Plus, RefreshCw, Settings2, ShieldCheck, Trash2, Unplug, X } from 'lucide-react';
import { ComposerAction, ComposerFrame, ConversationShell } from './ConversationFrame';
import { ComposerContextBar } from './ComposerContextBar';
import { ConversationScrollThumb } from './ConversationScrollThumb';
import { ScrollToBottomButton } from './ScrollToBottomButton';
import { followAfterScroll, type ScrollIntent } from './conversation-scroll';
import { PermissionPicker } from './PermissionPicker';
import { AttentionHighlight } from './AttentionHighlight';
import type { SshWorkbench } from './ssh-workbench';
import { createPortal } from 'react-dom';
import { SshDeviceSetup } from './SshDeviceSetup';
import { ComposerInput } from './ComposerInput';
import { CommandCatalog } from './CommandReference';
import { ConversationMessages } from './ConversationMessages';
import { DisclosureSelect } from './DisclosureSelect';
import { FileOpeningContext } from './FileOpening';
import { PermissionApproval } from './PermissionApproval';
import { PlanReview } from './PlanReview';
import { QuestionReview } from './QuestionReview';
import { SessionReferenceTitles } from './SessionReferenceLabel';
import { WorkingIndicator } from './WorkingIndicator';
import { permissionApprovalPresentation, redactApprovalText } from './approval-presentation';
import { fullAccessRiskPresentation } from './full-access-risk';
import type { InterfacePreferences } from './interface-presets';
import { planReview } from './plan-review';
import { questionnaire, type QuestionDraft } from './questionnaire';
import type { SshApproval, SshCatalog, SshHost, SshHostInput, SshHostProbe, SshWorkspaceBridge } from './ssh-workspace';
import { sshTurnBusy, useSshWorkspace } from './ssh-workspace-state';
import './ssh-workspace.css';

type Language = 'zh' | 'en';
type Workspace = ReturnType<typeof useSshWorkspace>;
type ApprovalAnswer = { confirmed?: boolean; cancelled?: boolean; value?: string };
const emptyCommands: [] = [];
const noAction = () => {};

function ToolButton({ label, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button className="icon-button" type="button" aria-label={label} data-tooltip={label} {...props}>{children}</button>;
}

function WorkspaceSelect({ children, ...props }: ComponentPropsWithoutRef<'select'>) {
  return <DisclosureSelect {...props}>
    <button type="button" tabIndex={-1} aria-hidden="true">{createElement('selectedcontent')}</button>
    {children}
  </DisclosureSelect>;
}

function HostEditor({ bridge, host, language, onSaved, onRemoved, onClose, report }: {
  bridge: SshWorkspaceBridge; host?: SshHost; language: Language; onSaved: (host: SshHost) => Promise<void>;
  onRemoved: () => Promise<void>; onClose: () => void; report: Workspace['report'];
}) {
  const [input, setInput] = useState<SshHostInput>(() => ({ label: host?.label ?? '', hostname: host?.hostname ?? '',
    username: host?.username ?? '', port: host?.port ?? 22, identityFile: host?.identityFile ?? '' }));
  const [probe, setProbe] = useState<SshHostProbe>();
  const [fingerprint, setFingerprint] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [candidates, setCandidates] = useState<SshHostInput[]>();
  const lock = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), []);
  const change = (value: Partial<SshHostInput>) => {
    setInput(previous => ({ ...previous, ...value })); setProbe(undefined); setFingerprint('');
  };
  const task = async (run: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await run(); } catch (error) { report(error); }
    finally { lock.current = false; setBusy(false); }
  };
  const matches = Boolean(probe && fingerprint.trim() === probe.fingerprint);
  const submit = () => void task(async () => {
    if (!probe) {
      setFingerprint('');
      setProbe(await bridge.inspectHost({ ...input, label: input.label.trim(), hostname: input.hostname.trim(), username: input.username.trim(),
        identityFile: input.identityFile?.trim() || undefined }));
    } else if (matches) await onSaved(await bridge.saveHost(probe.probeId, fingerprint.trim(), host?.id));
  });
  return <section className="ssh-host-editor" aria-label={host ? t('编辑 SSH 主机', 'Edit SSH host') : t('添加 SSH 主机', 'Add SSH host')}>
    <header><h2>{host ? t('编辑主机', 'Edit host') : t('添加主机', 'Add host')}</h2>
      <ToolButton label={t('关闭主机编辑', 'Close host editor')} disabled={busy} onClick={onClose}><X size={16}/></ToolButton>
    </header>
    <form onSubmit={event => { event.preventDefault(); submit(); }}>
      <fieldset disabled={busy}>
        {!host && (candidates === undefined ? <button type="button" onClick={() => void task(async () => setCandidates(await bridge.candidates()))}>
          <FolderOpen size={15}/>{t('从 SSH 配置选择', 'Choose from SSH config')}</button> :
          candidates.length ? <label>{t('SSH 配置候选', 'SSH config suggestions')}
            <WorkspaceSelect value="" onChange={event => {
              const selected = candidates.find(item => item.label === event.target.value);
              if (selected) change({ ...selected, identityFile: selected.identityFile ?? '' });
            }}><option value="">{t('选择设备', 'Choose device')}</option>
              {candidates.map(item => <option key={item.label} value={item.label}>{item.label} · {item.username}@{item.hostname}:{item.port}</option>)}
            </WorkspaceSelect></label> : <p className="muted">{t('没有可直接使用的配置。', 'No direct connections found.')}</p>)}
        <div className="ssh-host-fields">
          <label>{t('主机名称', 'Host name')}<input ref={first} required maxLength={80} value={input.label} onChange={event => change({ label: event.target.value })}/></label>
          <label>{t('SSH 主机地址', 'SSH host address')}<input required maxLength={253} spellCheck={false} value={input.hostname} onChange={event => change({ hostname: event.target.value })}/></label>
          <label>{t('SSH 用户名', 'SSH username')}<input required maxLength={64} spellCheck={false} value={input.username} onChange={event => change({ username: event.target.value })}/></label>
          <label>{t('SSH 端口', 'SSH port')}<input type="number" required min={1} max={65535} value={input.port || ''} onChange={event => change({ port: Number(event.target.value) })}/></label>
        </div>
        <div className="ssh-identity-field">
          <label>{t('SSH 私钥文件', 'SSH identity file')}<input value={input.identityFile ?? ''} spellCheck={false}
            placeholder={t('可留空，使用 SSH agent', 'Optional, use SSH agent')}
            onChange={event => change({ identityFile: event.target.value })}/></label>
          <ToolButton label={t('选择私钥文件', 'Choose SSH identity file')} onClick={() => void task(async () => {
            const path = await bridge.chooseIdentity();
            if (path) change({ identityFile: path });
          })}><FolderOpen size={16}/></ToolButton>
        </div>
        {probe && <div className="ssh-host-key">
          <strong>{t('主机返回的指纹', 'Fingerprint presented by host')}</strong>
          <code>{probe.fingerprint}</code>
          <label>{t('独立核验的主机指纹', 'Trusted host fingerprint')}<input required value={fingerprint} maxLength={120} spellCheck={false}
            autoComplete="off" onChange={event => setFingerprint(event.target.value)}/></label>
          <p className="muted">{t('请从主机本机或管理员处核对指纹。只在指纹完全一致时保存。',
            'Verify the fingerprint on the host or with its administrator. Save only when the fingerprints match.')}</p>
        </div>}
      </fieldset>
      <div className="button-row">
        {host && !confirmRemove && <button type="button" disabled={busy} onClick={() => setConfirmRemove(true)}><Trash2 size={15}/>{t('移除主机', 'Remove host')}</button>}
        {host && confirmRemove && <button type="button" disabled={busy} onClick={() => void task(async () => {
          await bridge.removeHost(host.id); await onRemoved();
        })}>{t('确认移除主机', 'Confirm remove host')}</button>}
        {probe && <button type="button" disabled={busy} onClick={() => { setProbe(undefined); setFingerprint(''); }}>{t('重新检查', 'Inspect again')}</button>}
        <button type="submit" className="primary" disabled={busy || (Boolean(probe) && !matches)}><ShieldCheck size={16}/>
          {probe ? t('保存主机', 'Save host') : t('检查主机密钥', 'Inspect host key')}</button>
      </div>
    </form>
  </section>;
}

function GenericApproval({ approval, language, onLater, onRespond }: {
  approval: SshApproval; language: Language; onLater: () => void; onRespond: (answer: ApprovalAnswer) => Promise<void>;
}) {
  const { request } = approval;
  const [value, setValue] = useState(request.prefill ?? '');
  const risk = fullAccessRiskPresentation(request, language);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const title = risk?.title ?? request.title ?? t('远端审批', 'Remote approval');
  return <section className="approval-drawer ssh-generic-approval" role="dialog" aria-label={title}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onLater(); } }}>
    <header className="approval-drawer-heading"><ClipboardCheck size={16}/><h2>{title}</h2></header>
    <div className="permission-approval-content">
      {(risk?.message || request.message) && <pre>{risk?.message ?? redactApprovalText(request.message ?? '')}</pre>}
      {request.method === 'select' ? <div className="ssh-approval-options">{request.options?.map((option, index) =>
        <button type="button" key={index} onClick={() => void onRespond({ value: option })}>{risk?.labels[index] ?? option}</button>)}</div>
        : request.method !== 'confirm' ? <textarea aria-label={t('审批答复', 'Approval answer')} value={value}
          placeholder={request.placeholder} onChange={event => setValue(event.target.value)}/> : null}
    </div>
    <footer className="button-row">
      <button type="button" onClick={onLater}>{t('稍后处理', 'Review later')}</button>
      <button type="button" onClick={() => void onRespond({ cancelled: true })}>{t('拒绝', 'Deny')}</button>
      {request.method !== 'select' && <button type="button" className="primary"
        onClick={() => void onRespond(request.method === 'confirm' ? { confirmed: true } : { value })}>{t('确认', 'Confirm')}</button>}
    </footer>
  </section>;
}

function SshConversation({ workbench, active, language, interfaceSettings, controls, newSession }: { workbench: SshWorkbench; active: boolean; controls: React.ReactNode; newSession: React.ReactNode;
  language: Language; interfaceSettings: InterfacePreferences }) {
  const { workspace, scroll, turns, pauseFollow } = workbench;
  const { state, fresh, connection, pending, opening, scope, draft, setDraft, run, report } = workspace;
  const [reviewOpen, setReviewOpen] = useState(false);
  const drafts = useMemo(() => new Map<string, QuestionDraft>(), [connection?.id, state?.turnId]);
  const touchY = useRef<number | undefined>(undefined);
  const intent = useRef<ScrollIntent | undefined>(undefined);
  const follow = useRef(!workspace.reading.has(scope));
  const [away, setAway] = useState(!follow.current);
  const onIntent = useCallback((direction: ScrollIntent) => {
    intent.current = direction;
    if (direction !== 'forward') {
      follow.current = direction === 'tail';
      setAway(!follow.current);
    }
  }, []);
  useLayoutEffect(() => {
    pauseFollow.current = () => onIntent('backward');
    return () => { pauseFollow.current = null; };
  }, [pauseFollow, onIntent]);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const busy = sshTurnBusy(state);
  const usable = Boolean(active && connection && state?.mounted && fresh && !opening);
  const submitting = pending?.intent.kind === 'submit' && pending.result !== 'uncertain';
  const operating = Boolean(pending);
  const showStop = busy || workspace.stopAvailable;
  const canSend = usable && !operating && !busy && state?.status !== 'starting';
  const canRespond = usable && !operating;
  const approval = state?.approvals[0];
  const shownApproval = reviewOpen && canRespond && Boolean(approval);
  const request = approval?.request;
  const plan = planReview(request);
  const feedback = request?.title === 'Desktop Plan refinements' && request.method === 'input';
  const question = questionnaire(request);
  const permission = permissionApprovalPresentation(request, state?.messages ?? [], language);
  const respond = async (answer: ApprovalAnswer) => { if (approval && canRespond) await run({ kind: 'approve', approval, answer }); };
  const followTail = useCallback(() => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && scroll.current?.contains(selection.anchorNode)) return;
    if (active && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [active]);
  useLayoutEffect(followTail, [followTail, state?.messages, busy, pending]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element || !active) return;
    const saved = workspace.reading.get(scope);
    if (saved !== undefined) element.scrollTop = saved;
    return () => {
      if (follow.current) workspace.reading.delete(scope);
      else {
        workspace.reading.set(scope, element.scrollTop);
        if (workspace.reading.size > 64) workspace.reading.delete(workspace.reading.keys().next().value!);
      }
    };
  }, [active, scope, workspace.reading]);
  useEffect(() => { if (!active || !connection) setReviewOpen(false); }, [active, connection?.id]);
  const send = () => {
    const message = draft.trim();
    if (canSend && message) { onIntent('tail'); void run({ kind: 'submit', message }); }
  };
  const stopLabel = t('停止任务', 'Stop task');
  const sendLabel = t('发送消息', 'Send message');
  const restricted = t('SSH 会话始终请求批准', 'SSH sessions always ask for approval');
  return <div className="main-content ssh-conversation">
    <ConversationShell scroll={scroll} touchY={touchY} turns={turns} language={language}
      messageCount={state?.messages.length ?? 0} onIntent={onIntent}>
    <div ref={scroll} className="conversation" id="ssh-conversation-scroll" aria-label={t('远端会话记录', 'Remote conversation transcript')}
      onScroll={event => {
        const target = event.currentTarget;
        const distance = target.scrollHeight - target.clientHeight - target.scrollTop;
        follow.current = followAfterScroll(follow.current, distance, intent.current);
        setAway(!follow.current);
      }}>
      {state?.truncated && <p className="ssh-history-limit muted" role="status">{t('仅显示近期记录。完整记录保留在主机。', 'Showing recent messages. The host retains the full transcript.')}</p>}
      {!state && <div className="session-reading-placeholder" aria-hidden="true"><span/><span/><span/></div>}
      {state && !state.messages.length && !busy && !submitting && newSession}
      <div className="messages">
        {!!state?.messages.length && <ConversationMessages messages={state.messages} platform={connection?.platform ?? 'linux'} language={language}
          awaitingToolCalls={permission ? [permission.callId] : undefined} busy={busy && usable} interfaceSettings={interfaceSettings}
          canEdit={false} openImage={noAction} edit={async () => {}} branch={noAction} onOpenSubagent={noAction} onError={report}
          onLayoutChange={followTail}/>}
        {usable && (busy || submitting) && <div className="working" role="status">
          <WorkingIndicator language={language} mode={approval ? 'waiting' : 'executing'}>
            {approval ? t('等待远端审批', 'Waiting for approval') : t('远端正在运行', 'Running on host')}
          </WorkingIndicator>
        </div>}
      </div>
    </div>
    </ConversationShell>
    {state && !state.mounted && connection && <div className="ssh-notice" role="status">
      <span>{t('此会话已卸载。重新打开只恢复记录，不续跑上次任务。', 'This session is not mounted. Reopening restores history without restarting the previous task.')}</span>
      <button type="button" disabled={!fresh || opening} onClick={() => void workspace.open(state.session.id)}>{t('重新打开远端会话', 'Reopen remote session')}</button>
    </div>}
    <ComposerFrame covered={shownApproval} approvals={<>
      <PlanReview key={`plan:${connection?.id}`} plan={plan} feedback={feedback} requestId={request?.id}
        open={shownApproval} zh={language === 'zh'} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      <PermissionApproval key={`permission:${connection?.id}`} presentation={permission} requestId={request?.id}
        open={shownApproval && !plan && !feedback && !question} language={language} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      <QuestionReview key={`question:${connection?.id}`} question={question} requestId={request?.id} open={shownApproval}
        zh={language === 'zh'} drafts={drafts} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      {approval && shownApproval && !plan && !feedback && !permission && !question &&
        <GenericApproval key={`${connection?.id}:${approval.turnId}:${request?.id}`} approval={approval}
          language={language} onLater={() => setReviewOpen(false)} onRespond={respond}/>}
    </>}>
        <ComposerContextBar queued={false}>
          {controls}
          {away && <ScrollToBottomButton language={language} onClick={() => { onIntent('tail'); followTail(); }}/>}
        </ComposerContextBar>
        <div className="composer">
          <ComposerInput key={scope} label={t('消息', 'Message')} placeholder={usable ? t('交给远端主机做什么？', 'What should the remote host work on?') :
            t('远端会话只读', 'Remote session is read-only')} value={draft} language={language}
            disabled={!usable || operating} onChange={setDraft} onPaste={event => { if (event.clipboardData.files.length) event.preventDefault(); }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault(); send();
            }}/>
          <div className="composer-tools">
            <PermissionPicker preset="ask" language={language} disabled={!canSend && !approval} supported={canSend}
              presetRestrictions={{ 'full-access': restricted, 'approve-for-me': restricted }} onSelect={async () => {}}
              launch={state?.launch && { ...state.launch, planArmed: state.launch.plan }} launchSupported={{ plan: true }}
              onLaunch={async (mode, enabled) => { if (mode === 'plan' && canSend) await run({ kind: 'plan', enabled }); }}
              onReview={approval && canRespond && !plan && !feedback && !question ? () => setReviewOpen(true) : undefined}/>
            {state?.launch?.plan && !approval && <button type="button" className="permission-trigger" aria-pressed="true"
              disabled={!canSend} onClick={() => void run({ kind: 'plan', enabled: false })}><ClipboardCheck size={15}/>Plan</button>}
            {approval && canRespond && (plan || feedback || question) && <AttentionHighlight variant="content"><button type="button"
              className={`permission-trigger permission-review${plan || feedback ? ' plan-review-trigger' : question ? ' question-review-trigger' : ''}`}
              aria-expanded={reviewOpen} onClick={() => setReviewOpen(value => !value)}>
              <ClipboardCheck size={15}/><span>{plan || feedback ? t('批阅计划', 'Review plan') : question ? t('回答问题', 'Answer questions') :
                t('处理审批', 'Review approval')}</span>
            </button></AttentionHighlight>}
            <div className="spacer"/>
            <small className="ssh-model" title={workspace.host?.label}>{t('远端', 'Remote')} · {state?.model
              ? `${state.model.provider} / ${state.model.id}` : t('主机配置', 'Host profile')}</small>
            <ComposerAction title={showStop ? stopLabel : sendLabel} mode={showStop ? 'stop' : 'send'}
              disabled={showStop ? !usable || !workspace.stopAvailable : !canSend || !draft.trim()}
              onClick={() => showStop ? void run({ kind: 'stop' }) : send()}/>
          </div>
        </div>
    </ComposerFrame>
    <ConversationScrollThumb scrollRef={scroll} scrollId="ssh-conversation-scroll" sessionId={scope} language={language}
      messageCount={state?.messages.length ?? 0} onScrollIntent={onIntent}/>
  </div>;
}

export function RemoteFolderIcon({ expanded = false, size = 15 }: { expanded?: boolean; size?: number }) {
  const Icon = expanded ? FolderOpen : Folder;
  return <span className="ssh-folder-icon" aria-hidden="true" style={{ width: size, height: size }}>
    <Icon size={size}/><Globe size={Math.round(size * .6)} strokeWidth={2.4}/>
  </span>;
}

function RemoteProject({ workspace, host, project, active, query, show, language, status, manage }: {
  workspace: Workspace; host: SshHost; project: SshCatalog[number]; active: boolean; query: string; show: () => void; language: Language;
  status: string; manage: () => void;
}) {
  const [closed, close] = useState(false);
  const [limit, setLimit] = useState(5);
  const current = active && workspace.route.hostId === host.id && workspace.route.projectId === project.id;
  const device = workspace.devices.get(host.id);
  const route = { hostId: host.id, projectId: project.id };
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const expanded = !closed || Boolean(query);
  const matches = project.sessions.filter(item => `${host.label} ${project.name} ${item.name}`.toLowerCase().includes(query));
  if (query && !matches.length) return null;
  const count = project.sessions.length;
  const description = `${host.label} · ${t(`${count} 个会话`, `${count} ${count === 1 ? 'session' : 'sessions'}`)}\n${status}\n${project.cwd}`;
  const manageLabel = t(`管理远端设备 ${host.label}`, `Manage remote device ${host.label}`);
  return <section className="workspace-group" data-ssh-project={project.id} aria-label={`${host.label}: ${project.cwd}`}>
    <div className={`workspace-heading${current ? ' current' : ''}`}>
      <button className="workspace-toggle" type="button" aria-expanded={expanded} aria-description={description}
        data-tooltip={`${project.name}\n${description}`} data-tooltip-side="right"
        aria-disabled={!!query || undefined} onClick={() => { if (!query) close(!closed); }}>
        <RemoteFolderIcon expanded={expanded}/><span>{project.name}</span>
      </button>
      <button className="ssh-project-host" type="button" aria-label={manageLabel} aria-description={status}
        data-tooltip={`${manageLabel} · ${status}\n${host.username}@${host.hostname}:${host.port}`} data-tooltip-side="right"
        onClick={manage}><span>{host.label}</span></button>
      <ToolButton label={t(`在 ${host.label} 的 ${project.name} 新建会话`, `New session in ${host.label}: ${project.name}`)}
        disabled={!device?.connection || device.stale || workspace.opening} onClick={() => { close(false); show(); void workspace.open(undefined, route); }}>
        <Plus size={15}/></ToolButton>
    </div>
    <div className="workspace-disclosure" aria-hidden={!expanded} inert={!expanded}><div className="workspace-sessions">
      {matches.map((item, index) => {
        const selected = current && workspace.route.sessionId === item.id;
        const activity = device?.connection && !device.stale && !device.error && item.activity;
        if (!query && index >= limit && !selected && !activity) return null;
        const status = activity === 'waiting' ? t('等待审批', 'Waiting for approval') : t('运行中', 'Running');
        return <div key={item.id} className={`session-row${selected ? ' selected' : ''}`} data-ssh-session={item.id}>
          <button aria-current={selected || undefined} type="button" onClick={() => { show(); workspace.navigate({ ...route, sessionId: item.id }); }}>
            {activity && <i className={`session-activity ${activity}`} role="img" aria-label={status} title={status}/>}
            <span>{item.name}</span>
          </button></div>;
      })}
      {!matches.length && <span className="workspace-empty">{t('暂无会话', 'No sessions yet')}</span>}
      {!query && matches.length > 5 && <button className="session-page" onClick={() => setLimit(limit < matches.length ? limit + 10 : 5)}>
        {limit < matches.length ? t('展开显示', 'Show more') : t('收起显示', 'Show less')}</button>}
    </div></div>
  </section>;
}

export function SshWorkspace({ bridge, workbench, active, language, interfaceSettings, onBack, sidebar, onShow, query, newSession }: {
  workbench: SshWorkbench;
  newSession: React.ReactNode;
  bridge: SshWorkspaceBridge; active: boolean; language: Language; interfaceSettings: InterfacePreferences; onBack: () => void;
  sidebar: HTMLDivElement | null; onShow: () => void; query: string;
}) {
  const { workspace, editor, setEditor, managing, setManaging } = workbench;
  const { host, route, projects, project, sessions, state, connection, connecting, pending, opening, report } = workspace;
  const editVersion = useRef(0);
  const editing = editVersion.current;
  const lang = (zh: string, en: string) => language === 'zh' ? zh : en;
  const issue = !workspace.issue && (workspace.readIssue || state?.error);
  const connected = Boolean(connection);
  const show = () => { editVersion.current++; setEditor(undefined); setManaging(false); onShow(); };
  const filter = query.trim().toLowerCase();
  const chat = Boolean(project && route.sessionId && (connected || workspace.retry || connecting) && !editor);
  const turnPending = workspace.acknowledgementAvailable
    ? lang('无法确认上次操作的结果。它可能已执行，系统不会自动重发。', 'The previous action may have run, but its outcome is unknown. Nothing will be replayed.')
    : pending?.epoch === connection?.epoch ?
    pending?.result === 'uncertain' ? lang('正在向主机核对上次操作，未自动重发。', 'Checking the last action with the host. Nothing has been replayed.') :
      lang('等待主机确认操作', 'Waiting for the host to confirm the action') :
    lang('上次操作未确认，未自动重发。', 'The last action was not confirmed or replayed.');
  const status = connected ? lang('已连接', 'Connected') : connecting ? lang('正在连接', 'Connecting') : lang('未连接', 'Disconnected');
  const controls = <div className="ssh-target">
    <ToolButton label={lang('返回本机工作区', 'Return to local workspace')} onClick={onBack}><ArrowLeft size={16}/></ToolButton>
    <span className="ssh-status" role="status" data-connected={connected} title={status}><i aria-hidden="true"/>{host?.label ?? status}</span>
    {project && <code title={project.cwd}>{project.name}</code>}
    {chat && <ToolButton label={lang('管理远端设备', 'Manage remote devices')} aria-expanded={managing}
      onClick={() => managing ? setManaging(false) : workbench.manage()}><Settings2 size={16}/></ToolButton>}
    {connection && <ToolButton label={lang('断开主机', 'Disconnect host')} disabled={connecting || !!editor}
      onClick={() => void workspace.disconnect()}><Unplug size={16}/></ToolButton>}
  </div>;
  return <FileOpeningContext.Provider value={workbench.files}><CommandCatalog.Provider value={emptyCommands}><SessionReferenceTitles.Provider value={undefined}>
    {sidebar && createPortal(workspace.hosts.map(item => {
      const device = workspace.devices.get(item.id);
      const phase = device?.connecting || device?.retry ? 'connecting' : device?.error ? 'error'
        : device?.connection ? device.stale ? 'connecting' : 'online' : 'offline';
      const deviceStatus = phase === 'connecting' ? lang('连接中', 'Connecting') : phase === 'error' ? lang('需检查', 'Check connection')
        : phase === 'online' ? lang('已连接', 'Connected') : lang('离线', 'Offline');
      const manage = (projectId?: string) => {
        show();
        if (!projectId) workspace.selectHost(item.id);
        else if (route.hostId !== item.id || route.projectId !== projectId) workspace.navigate({ hostId: item.id, projectId });
        workbench.manage();
      };
      if (filter && !device?.catalog?.some(row => row.sessions.some(session =>
        `${item.label} ${row.name} ${session.name}`.toLowerCase().includes(filter)))) return null;
      return <div key={item.id} className="ssh-device" data-ssh-device={item.id} data-connection={phase}>
        {!device?.catalog?.length && <div className="workspace-heading">
          <button className="workspace-toggle" type="button" data-tooltip={`${item.username}@${item.hostname}:${item.port}`} onClick={() => manage()}>
            <Globe size={15}/><span>{item.label}</span><small>{deviceStatus}</small>
          </button>
        </div>}
        {device?.catalog?.map(row => <RemoteProject key={row.id} workspace={workspace} host={item} active={active}
          project={row} query={filter} show={show} language={language} status={deviceStatus} manage={() => manage(row.id)}/>)}
      </div>;
    }), sidebar)}
    <section className="ssh-workspace" id="ssh-workspace" aria-label={lang('SSH 工作区', 'SSH workspace')}>
      {!chat && <header className="ssh-header">{controls}</header>}
      <div className="ssh-navigation" hidden={chat && !managing}>
        <label>{lang('SSH 主机', 'SSH host')}
          <WorkspaceSelect value={route.hostId} disabled={Boolean(editor)} onChange={event => workspace.selectHost(event.target.value)}>
            <option value="">{lang('选择主机', 'Choose a host')}</option>
            {workspace.hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </WorkspaceSelect>
        </label>
        <ToolButton label={lang('添加 SSH 主机', 'Add SSH host')} disabled={Boolean(editor)} onClick={() => setEditor('new')}><Plus size={16}/></ToolButton>
        {!connected && <div className="ssh-navigation-actions">
          <ToolButton label={lang('编辑 SSH 主机', 'Edit SSH host')} disabled={connecting || !!workspace.retry || !host || Boolean(editor)} onClick={() => setEditor('edit')}><Pencil size={15}/></ToolButton>
          <button type="button" disabled={!host || connecting || Boolean(editor)} onClick={() => void workspace.connect()}>
            <Plug size={16}/>{lang('连接主机', 'Connect host')}
          </button>
        </div>}
        {(connected || project) && <label>{lang('远端项目文件夹', 'Remote project folder')}
          <WorkspaceSelect value={project?.id ?? ''} disabled={!connected || opening} onChange={event => workspace.selectProject(event.target.value)}>
            <option value="">{lang('选择远端项目', 'Choose a remote project')}</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name} ({item.cwd})</option>)}
          </WorkspaceSelect>
        </label>}
        {project && <label>{lang('远端会话', 'Remote session')}
          <WorkspaceSelect value={route.sessionId ?? ''} disabled={!connected || opening} onChange={event => workspace.selectSession(event.target.value)}>
            <option value="">{lang('选择会话', 'Choose a session')}</option>
            {sessions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            {!sessions.some(item => item.id === route.sessionId) && route.sessionId &&
              <option value={route.sessionId}>{state?.session.name ?? lang('上次打开的会话', 'Last opened session')}</option>}
          </WorkspaceSelect>
        </label>}
        {connected && <div className="ssh-navigation-actions">
          <ToolButton label={lang('刷新远端项目和会话', 'Refresh remote projects and sessions')} onClick={workspace.refresh}><RefreshCw size={15}/></ToolButton>
          <ToolButton label={lang('新建远端会话', 'New remote session')} disabled={!project || opening}
            onClick={() => void workspace.open()}><Plus size={18}/></ToolButton>
        </div>}
        {!editor && <SshDeviceSetup key={connection?.id ?? host?.id} workspace={workspace} bridge={bridge} zh={language === 'zh'}/>}
      </div>
      {workspace.lost && <div className="ssh-notice" role="status">
        <span>{lang('连接已中断。当前记录只读，重连后会重新核对主机状态。', 'Connection lost. History is read-only until the host state is checked on reconnect.')}</span>
        {!!workspace.retry && <button onClick={() => void workspace.disconnect()}>{lang('取消重连', 'Cancel reconnect')}</button>}
      </div>}
      {pending && <div className="ssh-notice" role="status"><span>{turnPending}</span>
        {workspace.acknowledgementAvailable && <button type="button" onClick={workspace.acknowledge}>
          {lang('确认知悉，不重发', 'Acknowledge without replay')}
        </button>}
      </div>}
      {issue && <div className="ssh-notice ssh-issue" role="alert"><AlertCircle size={16}/><span>{issue}</span>
      </div>}
      {editor ? <div className="ssh-setup-scroll"><HostEditor bridge={bridge} host={editor === 'edit' ? host : undefined} language={language}
        report={report} onClose={() => { setEditor(undefined); workspace.clearIssue(); }}
        onSaved={async value => {
          await workspace.refreshHosts();
          if (editing === editVersion.current && workspace.isSelected(route.hostId, connection?.id)) { workspace.selectHost(value.id); setEditor(undefined); }
        }} onRemoved={async () => {
          await workspace.refreshHosts();
          if (editing === editVersion.current && workspace.isSelected(route.hostId, connection?.id)) { workspace.selectHost(''); setEditor(undefined); }
        }}/></div> :
      <div className="ssh-body">
        {project && route.sessionId ? <SshConversation key={workspace.scope} workbench={workbench} active={active} controls={chat && controls}
          language={language} interfaceSettings={interfaceSettings} newSession={newSession}/> : <div className="ssh-empty">
          {project ? <RemoteFolderIcon size={28} expanded/> : <Globe size={28}/>}<h2>{!connected ? lang('SSH 主机', 'SSH hosts') : !project ? lang('远端项目', 'Remote projects') : lang('远端会话', 'Remote sessions')}</h2>
          {!connected ? <button type="button" disabled={connecting} onClick={host ? () => void workspace.connect() : () => setEditor('new')}>
            {host ? <Plug size={15}/> : <Plus size={15}/>}
            {host ? lang('连接到所选主机', 'Connect to selected host') : lang('添加主机', 'Add host')}
          </button> : project ? <button type="button" disabled={opening} onClick={() => void workspace.open()}>
            <Plus size={16}/>{lang('新建会话', 'New session')}
          </button> : <p className="muted">{projects.length ? lang('选择一个远端项目文件夹', 'Choose a remote project folder') :
            lang('主机尚未返回已登记的项目', 'No registered projects returned by the host')}</p>}
        </div>}
      </div>}
      <div ref={workbench.bottomHost} className="terminal-bottom-slot"/>
    </section>
  </SessionReferenceTitles.Provider></CommandCatalog.Provider></FileOpeningContext.Provider>;
}
