import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ComponentPropsWithoutRef } from 'react';
import { AlertCircle, ArrowLeft, ClipboardCheck, FileText, FolderOpen, GitBranch, Link2, Pencil, Plug, Plus, RefreshCw, Server, ShieldCheck, Terminal, Trash2, Unplug, X } from 'lucide-react';
import { ComposerActionIcon } from './ComposerActionIcon';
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
import type { SshApproval, SshHost, SshHostInput, SshHostProbe, SshWorkspaceBridge } from './ssh-workspace';
import { sshTurnBusy, useSshWorkspace } from './ssh-workspace-state';
import { SshWorkspaceTools, sshToolIds, type SshTool } from './SshWorkspaceTools';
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

function SshConversation({ workspace, active, language, interfaceSettings }: { workspace: Workspace; active: boolean;
  language: Language; interfaceSettings: InterfacePreferences }) {
  const { state, fresh, connection, pending, opening, scope, draft, setDraft, run, report } = workspace;
  const [reviewOpen, setReviewOpen] = useState(false);
  const drafts = useMemo(() => new Map<string, QuestionDraft>(), [connection?.id, state?.turnId]);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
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
  useEffect(() => { if (!active || !connection) setReviewOpen(false); }, [active, connection?.id]);
  const send = () => {
    const message = draft.trim();
    if (canSend && message) { follow.current = true; void run({ kind: 'submit', message }); }
  };
  const stopLabel = t('停止任务', 'Stop task');
  const sendLabel = t('发送消息', 'Send message');
  return <div className="ssh-conversation">
    <div ref={scroll} className="conversation" aria-label={t('远端会话记录', 'Remote conversation transcript')}
      onScroll={event => {
        const target = event.currentTarget;
        follow.current = target.scrollHeight - target.clientHeight - target.scrollTop < 60;
      }}>
      {state?.truncated && <p className="ssh-history-limit muted" role="status">{t('仅显示近期记录。完整记录保留在主机。', 'Showing recent messages. The host retains the full transcript.')}</p>}
      {!state?.messages.length && !busy && <div className="ssh-empty">
        <Server size={26}/><h2>{state ? t('远端会话', 'Remote session') : t('正在读取远端会话', 'Reading remote session')}</h2>
        {state && <code title={workspace.project?.cwd}>{workspace.project?.cwd}</code>}
      </div>}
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
    {state && !state.mounted && connection && <div className="ssh-notice" role="status">
      <span>{t('此会话已卸载。重新打开只恢复记录，不续跑上次任务。', 'This session is not mounted. Reopening restores history without restarting the previous task.')}</span>
      <button type="button" disabled={!fresh || opening} onClick={() => void workspace.open(state.session.id)}>{t('重新打开远端会话', 'Reopen remote session')}</button>
    </div>}
    <div className="composer-wrap">
      <div className="composer-underlay" inert={shownApproval}>
        <div className="composer">
          <ComposerInput key={scope} label={t('消息', 'Message')} placeholder={usable ? t('交给远端主机做什么？', 'What should the remote host work on?') :
            t('远端会话只读', 'Remote session is read-only')} value={draft} language={language}
            disabled={!usable || operating} onChange={setDraft} onPaste={event => { if (event.clipboardData.files.length) event.preventDefault(); }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault(); send();
            }}/>
          <div className="composer-tools">
            <button type="button" className="permission-trigger" aria-pressed={Boolean(state?.launch?.plan)}
              disabled={!canSend} onClick={() => void run({ kind: 'plan', enabled: !state?.launch?.plan })}>
              <ClipboardCheck size={15}/><span>Plan</span>
            </button>
            {approval && canRespond && <button type="button"
              className={`permission-trigger permission-review${plan || feedback ? ' plan-review-trigger' : question ? ' question-review-trigger' : ''}`}
              aria-expanded={reviewOpen} onClick={() => setReviewOpen(value => !value)}>
              <ClipboardCheck size={15}/><span>{plan || feedback ? t('批阅计划', 'Review plan') : question ? t('回答问题', 'Answer questions') :
                t('处理审批', 'Review approval')}</span>
            </button>}
            <div className="spacer"/>
            <button type="button" aria-label={showStop ? stopLabel : sendLabel} data-tooltip={showStop ? stopLabel : sendLabel}
              className={showStop ? 'stop-button' : 'send-button'} disabled={showStop ? !usable || !workspace.stopAvailable : !canSend || !draft.trim()}
              onClick={() => showStop ? void run({ kind: 'stop' }) : send()}>
              <ComposerActionIcon stop={showStop}/>
            </button>
          </div>
        </div>
      </div>
      <PlanReview key={`plan:${connection?.id}`} plan={plan} feedback={feedback} requestId={request?.id}
        open={shownApproval} zh={language === 'zh'} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      <PermissionApproval key={`permission:${connection?.id}`} presentation={permission} requestId={request?.id}
        open={shownApproval && !plan && !feedback && !question} language={language} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      <QuestionReview key={`question:${connection?.id}`} question={question} requestId={request?.id} open={shownApproval}
        zh={language === 'zh'} drafts={drafts} onLater={() => setReviewOpen(false)} onRespond={respond}/>
      {approval && shownApproval && !plan && !feedback && !permission && !question &&
        <GenericApproval key={`${connection?.id}:${approval.turnId}:${request?.id}`} approval={approval}
          language={language} onLater={() => setReviewOpen(false)} onRespond={respond}/>}
    </div>
  </div>;
}

export function SshWorkspace({ bridge, active, language, interfaceSettings, onBack }: {
  bridge: SshWorkspaceBridge; active: boolean; language: Language; interfaceSettings: InterfacePreferences; onBack: () => void;
}) {
  const workspace = useSshWorkspace(bridge, active, language);
  const { host, route, projects, project, sessions, state, connection, connecting, pending, opening, report } = workspace;
  const [editor, setEditor] = useState<'new' | 'edit'>();
  const [tool, setTool] = useState<SshTool>();
  const title = useRef<HTMLHeadingElement>(null);
  const lang = (zh: string, en: string) => language === 'zh' ? zh : en;
  const opened = useMemo(() => ({
    remote: true as const, openFile: async () => { throw new Error('Open files from the SSH file preview'); },
    openWeb: async () => { throw new Error('Open remote previews through port forwarding'); }, onError: report,
  }), [report]);
  useLayoutEffect(() => { if (active) title.current?.focus({ preventScroll: true }); }, [active]);
  useEffect(() => { setTool(undefined); }, [connection?.id, project?.id]);
  const issue = workspace.issue || workspace.readIssue || state?.error;
  const connected = Boolean(connection);
  const turnPending = workspace.acknowledgementAvailable
    ? lang('无法确认上次操作的结果。它可能已执行，系统不会自动重发。', 'The previous action may have run, but its outcome is unknown. Nothing will be replayed.')
    : pending?.epoch === connection?.epoch ?
    pending?.result === 'uncertain' ? lang('正在向主机核对上次操作，未自动重发。', 'Checking the last action with the host. Nothing has been replayed.') :
      lang('等待主机确认操作', 'Waiting for the host to confirm the action') :
    lang('上次操作未确认，未自动重发。', 'The last action was not confirmed or replayed.');
  const status = connected ? lang('已连接', 'Connected') : connecting ? lang('正在连接', 'Connecting') : lang('未连接', 'Disconnected');
  const tools = [
    { id: 'file', label: lang('文件预览', 'File preview'), icon: FileText },
    { id: 'changes', label: lang('变更', 'Changes'), icon: GitBranch },
    { id: 'terminal', label: lang('终端', 'Terminal'), icon: Terminal },
    { id: 'preview', label: lang('端口转发', 'Port forwarding'), icon: Link2 },
  ] as const;
  return <FileOpeningContext.Provider value={opened}><CommandCatalog.Provider value={emptyCommands}><SessionReferenceTitles.Provider value={undefined}>
    <section className="ssh-workspace" id="ssh-workspace" aria-label={lang('SSH 工作区', 'SSH workspace')}>
      <header className="ssh-header">
        <ToolButton label={lang('返回本机工作区', 'Return to local workspace')} onClick={onBack}><ArrowLeft size={17}/></ToolButton>
        <h1 tabIndex={-1} ref={title}>{lang('SSH 工作区', 'SSH workspace')}</h1>
        <span className="ssh-status" role="status" data-connected={connected}><i aria-hidden="true"/>{status}</span>
        <div className="spacer"/>
        {connection && <ToolButton label={lang('断开主机', 'Disconnect host')} disabled={connecting} onClick={() => void workspace.disconnect()}><Unplug size={17}/></ToolButton>}
      </header>
      <div className="ssh-navigation">
        <label>{lang('SSH 主机', 'SSH host')}
          <WorkspaceSelect value={route.hostId} disabled={connecting || connected || Boolean(editor)} onChange={event => workspace.selectHost(event.target.value)}>
            <option value="">{lang('选择主机', 'Choose a host')}</option>
            {workspace.hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </WorkspaceSelect>
        </label>
        {!connected && <div className="ssh-navigation-actions">
          <ToolButton label={lang('添加 SSH 主机', 'Add SSH host')} disabled={connecting || Boolean(editor)} onClick={() => setEditor('new')}><Plus size={16}/></ToolButton>
          <ToolButton label={lang('编辑 SSH 主机', 'Edit SSH host')} disabled={connecting || !host || Boolean(editor)} onClick={() => setEditor('edit')}><Pencil size={15}/></ToolButton>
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
      </div>
      {project && host && <div className="ssh-target-bar">
        <div className="ssh-target"><Server size={15}/><span title={`${host.username}@${host.hostname}:${host.port}`}>{host.label}</span>
          <code title={project.cwd}>{project.cwd}</code></div>
        <div className="ssh-tool-buttons" aria-label={lang('远端项目工具', 'Remote project tools')}>
          {tools.map(item => <ToolButton key={item.id} label={item.label} aria-pressed={tool === item.id}
            aria-controls={tool === item.id && connected ? sshToolIds[item.id] : undefined} disabled={!connected}
            onClick={() => setTool(value => value === item.id ? undefined : item.id)}><item.icon size={17}/></ToolButton>)}
        </div>
      </div>}
      {workspace.lost && <div className="ssh-notice" role="status">
        <span>{lang('连接已中断。当前记录只读，重连后会重新核对主机状态。', 'Connection lost. History is read-only until the host state is checked on reconnect.')}</span>
      </div>}
      {pending && <div className="ssh-notice" role="status"><span>{turnPending}</span>
        {workspace.acknowledgementAvailable && <button type="button" onClick={workspace.acknowledge}>
          {lang('确认知悉，不重发', 'Acknowledge without replay')}
        </button>}
      </div>}
      {issue && <div className="ssh-notice ssh-issue" role="alert"><AlertCircle size={16}/><span>{issue}</span>
        {workspace.issue && <ToolButton label={lang('关闭错误提示', 'Dismiss error')} onClick={workspace.clearIssue}><X size={15}/></ToolButton>}
      </div>}
      {editor ? <div className="ssh-setup-scroll"><HostEditor bridge={bridge} host={editor === 'edit' ? host : undefined} language={language}
        report={report} onClose={() => { setEditor(undefined); workspace.clearIssue(); }}
        onSaved={async value => {
          await workspace.refreshHosts(); workspace.selectHost(value.id); setEditor(undefined);
        }} onRemoved={async () => {
          await workspace.refreshHosts(); workspace.selectHost(''); setEditor(undefined);
        }}/></div> :
      <div className="ssh-body">
        {project && route.sessionId ? <SshConversation key={workspace.scope} workspace={workspace} active={active}
          language={language} interfaceSettings={interfaceSettings}/> : <div className="ssh-empty">
          <Server size={28}/><h2>{!connected ? lang('SSH 主机', 'SSH hosts') : !project ? lang('远端项目', 'Remote projects') : lang('远端会话', 'Remote sessions')}</h2>
          {!connected ? <button type="button" disabled={connecting} onClick={host ? () => void workspace.connect() : () => setEditor('new')}>
            {host ? <Plug size={15}/> : <Plus size={15}/>}
            {host ? lang('连接到所选主机', 'Connect to selected host') : lang('添加主机', 'Add host')}
          </button> : project ? <button type="button" disabled={opening} onClick={() => void workspace.open()}>
            <Plus size={16}/>{lang('新建会话', 'New session')}
          </button> : <p className="muted">{projects.length ? lang('选择一个远端项目文件夹', 'Choose a remote project folder') :
            lang('主机尚未返回已登记的项目', 'No registered projects returned by the host')}</p>}
        </div>}
        {active && connection && project && tool && <SshWorkspaceTools key={`${connection.id}:${project.id}:${tool}`}
          bridge={bridge} connection={connection} project={project} tool={tool} live={workspace.isProjectCurrent}
          language={language} messages={state?.messages ?? []} busy={sshTurnBusy(state)} onClose={() => setTool(undefined)} report={report}/>}
      </div>}
    </section>
  </SessionReferenceTitles.Provider></CommandCatalog.Provider></FileOpeningContext.Provider>;
}
