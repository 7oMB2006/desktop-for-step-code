import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ComponentPropsWithoutRef } from 'react';
import { AlertCircle, ArrowLeft, ClipboardCheck, Folder, FolderOpen, FolderPlus, Globe, Pencil, Plug, Plus, Settings2, ShieldCheck, Trash2, Unplug, X } from 'lucide-react';
import { ComposerAction, ComposerFrame, ConversationShell } from './ConversationFrame';
import { ComposerContextBar, ComposerPreparationStatus } from './ComposerContextBar';
import { ComposerMenu } from './ComposerMenu';
import { ComposerAttachments, importComposerFiles } from './ComposerAttachments';
import { MAX_ATTACHMENTS, imageBatchTooLarge } from './attachment-limits';
import { LaunchStatus } from './LaunchStatus';
import { QueuePreview } from './QueuePreview';
import { IconButton } from './IconButton';
import type { LaunchMode } from './launch-state';
import { captureDiagramQuote, findQuotedDiagram, type OpenConversationImage } from './ConversationMedia';
import { SelectionToolbar } from './SelectionToolbar';
import { QuotePreview } from './QuotePreview';
import { QuoteAnnotations } from './QuoteAnnotations';
import { MAX_ANNOTATION_LENGTH, MAX_QUOTES, MAX_QUOTE_LENGTH, quotePresentation, sameQuoteSelection, type ChatQuote } from './chat-quotes';
import { composerInput } from './composer-input';
import { mountTranscriptMessage } from './transcript-window';
import { sshSessionTitle, unsavedTranscript, type SshDraftAttachment } from './ssh-workspace';
import { messageText } from './conversation-presentation';
import { attachmentPresentation } from './attachment-references';
import { Archive, Copy, EyeOff, MoreHorizontal, Pin, PinOff, RotateCcw, ShieldAlert } from 'lucide-react';
import { sshProjectKey, type SidebarProject } from './ssh-sidebar';
import { AppMenu } from './AppMenu';
import { ConversationScrollThumb } from './ConversationScrollThumb';
import { ScrollToBottomButton } from './ScrollToBottomButton';
import { followAfterScroll, type ScrollIntent } from './conversation-scroll';
import { PermissionPicker } from './PermissionPicker';
import { AttentionHighlight } from './AttentionHighlight';
import type { SshSettingsTarget, SshWorkbench } from './ssh-workbench';
import { createPortal } from 'react-dom';
import { SshDeviceSetup } from './SshDeviceSetup';
import { needsHostStart } from './ssh-devices';
import { ModelEffortPicker } from './ModelEffortPicker';
import { ComposerInput } from './ComposerInput';
import { CommandCatalog } from './CommandReference';
import { CommandContextUsage } from './ContextCommandIcon';
import { ContextRing } from './ContextRing';
import { ConversationMessages } from './ConversationMessages';
import { DisclosureSelect } from './DisclosureSelect';
import { DisclosureChevron } from './DisclosureChevron';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import { FileOpeningContext } from './FileOpening';
import { PermissionApproval } from './PermissionApproval';
import { PlanReview } from './PlanReview';
import { QuestionReview } from './QuestionReview';
import { SessionReferenceTitles } from './SessionReferenceLabel';
import { SessionSearchText } from './SessionSearchText';
import { sessionMatcher } from './session-search';
import { sessionLabelPresentation, type SidebarContextMenu } from './SidebarTree';
import { allSessionLabels, sessionLabelIds, sshLabelKey, type SessionLabelState, type SessionLabel } from './session-labels';
import { initialRows, pageSize, sessionPage } from './session-page';
import { WorkingIndicator } from './WorkingIndicator';
import { PerformanceBar } from './PerformanceBar';
import { permissionApprovalPresentation, redactApprovalText } from './approval-presentation';
import { fullAccessRiskCopy, fullAccessRiskPresentation } from './full-access-risk';
import type { InterfacePreferences } from './interface-presets';
import { planReview } from './plan-review';
import { questionnaire, type QuestionDraft } from './questionnaire';
import type { SshApproval, SshCatalog, SshDeployment, SshHost, SshHostInput, SshHostProbe, SshWorkspaceBridge } from './ssh-workspace';
import { errorText, sshTurnBusy, useSshWorkspace } from './ssh-workspace-state';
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

function HostEditor({ bridge, host, language, onSaved, onRemoved, onClose }: {
  bridge: SshWorkspaceBridge; host?: SshHost; language: Language; onSaved: (host: SshHost) => Promise<void>;
  onRemoved: () => Promise<void>; onClose: () => void;
}) {
  const [input, setInput] = useState<SshHostInput>(() => ({ label: host?.label ?? '', hostname: host?.hostname ?? '',
    username: host?.username ?? '', port: host?.port ?? 22, identityFile: host?.identityFile ?? '' }));
  const [probe, setProbe] = useState<SshHostProbe>();
  const [fingerprint, setFingerprint] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [candidates, setCandidates] = useState<SshHostInput[]>();
  const importButton = useRef<HTMLButtonElement>(null);
  const closeImport = useCallback(() => setCandidates(undefined), []);
  const [agent, setAgent] = useState(Boolean(host && !host.identityFile));
  const [expanded, setExpanded] = useState(false);
  const help = useAnimatedDisclosure(expanded);
  const [result, setResult] = useState<SshDeployment>();
  const [testing, setTesting] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const importLabel = t('从 SSH 配置导入', 'Import from SSH config');
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), []);
  const resetCheck = () => {
    setProbe(undefined); setFingerprint(''); setResult(undefined); setError(''); setConfirmRemove(false);
  };
  const change = (value: Partial<SshHostInput>) => {
    setInput(previous => ({ ...previous, ...value })); closeImport(); resetCheck();
  };
  const task = async (run: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await run(); } catch (error) {
      setError(errorText(error, language, t('操作失败，请检查主机配置后重试。', 'Check the host settings and try again.')));
    } finally { lock.current = false; setBusy(false); setTesting(false); setInspecting(false); }
  };
  const matches = Boolean(probe && fingerprint.trim() === probe.fingerprint);
  const inspect = () => task(async () => {
    resetCheck(); setInspecting(true);
    setProbe(await bridge.inspectHost({ ...input, label: input.label.trim(), hostname: input.hostname.trim(), username: input.username.trim(),
      identityFile: agent ? undefined : input.identityFile?.trim() }));
  });
  const testConnection = () => task(async () => {
    if (!probe || !matches) return;
    setTesting(true); setResult(undefined);
    setResult(await bridge.testHost(probe.probeId, fingerprint.trim()));
  });
  return <section className="ssh-host-editor" aria-label={host ? t('编辑 SSH 主机', 'Edit SSH host') : t('添加 SSH 主机', 'Add SSH host')}>
    <header><h2>{host ? t('编辑主机', 'Edit host') : t('添加主机', 'Add host')}</h2>
      {!host && <button className="ssh-host-import" type="button" ref={importButton} aria-haspopup="menu"
        aria-expanded={!!candidates?.length} disabled={busy} onClick={() => {
          if (candidates?.length) return closeImport();
          void task(async () => setCandidates(await bridge.candidates()));
        }}><FolderOpen size={15}/>{importLabel}<DisclosureChevron/></button>}
      {!!candidates?.length && <AppMenu open commands anchor={importButton} label={importLabel} onClose={closeImport}
        items={candidates.map(item => ({ id: item.label, label: `${item.label} · ${item.username}@${item.hostname}:${item.port}`, icon: <Globe/> }))}
        onSelect={id => {
          const selected = candidates.find(item => item.label === id);
          if (!selected) return;
          setAgent(!selected.identityFile);
          change({ ...selected, identityFile: selected.identityFile ?? '' });
          first.current?.focus();
        }}/>}
      <ToolButton label={t('关闭主机编辑', 'Close host editor')} disabled={busy} onClick={onClose}><X size={16}/></ToolButton>
    </header>
    {candidates?.length === 0 && <p role="status" className="muted">{t('未找到可直接导入的主机，可手动填写。', 'No direct hosts to import. Enter the details manually.')}</p>}
    <form onSubmit={event => {
      event.preventDefault();
      if (!probe) void inspect();
      else if (matches) void task(async () => onSaved(await bridge.saveHost(probe.probeId, fingerprint.trim(), host?.id)));
    }}>
      <fieldset disabled={busy}>
        <div className="ssh-host-fields">
          <label>{t('主机名称', 'Host name')}<input ref={first} required maxLength={96} value={input.label} onChange={event => change({ label: event.target.value })}/></label>
          <label>{t('SSH 主机地址', 'SSH host address')}<input required maxLength={253} spellCheck={false} value={input.hostname} onChange={event => change({ hostname: event.target.value })}/></label>
          <label>{t('SSH 用户名', 'SSH username')}<input required maxLength={64} spellCheck={false} value={input.username} onChange={event => change({ username: event.target.value })}/></label>
          <label>{t('SSH 端口', 'SSH port')}<input type="number" required min={1} max={65535} value={input.port || ''} onChange={event => change({ port: Number(event.target.value) })}/></label>
        </div>
        <div className="ssh-host-auth">
          <label>{t('身份验证', 'Authentication')}<DisclosureSelect value={agent ? 'agent' : 'file'} onChange={event => {
            setAgent(event.target.value === 'agent'); resetCheck();
          }}>
            <option value="file">{t('SSH 私钥', 'SSH key')}</option><option value="agent">SSH Agent</option>
          </DisclosureSelect></label>
          {!agent && <div className="ssh-identity-field">
            <label>{t('SSH 私钥文件', 'SSH identity file')}<input required value={input.identityFile ?? ''} title={input.identityFile || undefined} spellCheck={false}
              placeholder={t('私钥文件的绝对路径', 'Absolute path to the private key')}
              onChange={event => change({ identityFile: event.target.value })}/></label>
            <ToolButton label={t('选择私钥文件', 'Choose SSH identity file')} onClick={() => void task(async () => {
              const path = await bridge.chooseIdentity();
              if (path) change({ identityFile: path });
            })}><FolderOpen size={16}/></ToolButton>
          </div>}
        </div>
        <details className="ssh-host-help" ref={help.details}>
          <summary aria-expanded={expanded} onClick={event => { event.preventDefault(); setExpanded(!expanded); }}>
            {t('连接要求', 'Connection requirements')}<DisclosureChevron/>
          </summary>
          <div ref={help.body} inert={!expanded}><p>{t('远端需开启 SSH 并已授权你的公钥。使用无需交互的私钥，或在 SSH Agent 中解锁密钥。暂不支持密码登录。',
            'The host must allow SSH and authorize your public key. Use a non-interactive key file or unlock a key in your SSH agent. Password login is not supported.')}</p></div>
        </details>
        {probe && <div className="ssh-host-key">
          <strong>{t('主机返回的指纹', 'Fingerprint presented by host')}</strong>
          <code>{probe.fingerprint}</code>
          <label>{t('独立核验的主机指纹', 'Trusted host fingerprint')}<input required value={fingerprint} maxLength={120} spellCheck={false}
            placeholder="SHA256:…" autoComplete="off" onChange={event => { setFingerprint(event.target.value); setResult(undefined); setError(''); }}/></label>
          {fingerprint.trim() && !matches ? <p role="alert">{t('指纹不匹配，请核对目标主机。', 'Fingerprint mismatch. Verify the destination host.')}</p>
            : !matches ? <p className="muted">{t('请填写从远端设备或管理员处独立取得的 Ed25519 指纹。',
              'Enter the Ed25519 fingerprint obtained independently from the host or its administrator.')}</p>
            : !result && <p className="muted">{t('测试会通过 SSH 检查远端平台和宿主安装状态，不安装或启动宿主。',
              'The test checks the platform and installation over SSH without installing or starting the host service.')}</p>}
        </div>}
      </fieldset>
      {error ? <p role="alert">{error}</p> : result && <p className="ssh-host-result" role="status">
        <ShieldCheck size={15}/>{t('SSH 测试通过', 'SSH test passed')} · {result.target} · {result.installed !== 'none'
          ? t('检测到宿主目录', 'Host directory found') : result.digest ? t('保存后可安装宿主', 'Host can be installed after saving')
          : t('未安装宿主，此客户端未附对应安装包', 'Host not installed. No matching bundle in this client.')}
      </p>}
      <div className="button-row">
        {host && !confirmRemove && <button type="button" disabled={busy} onClick={() => setConfirmRemove(true)}><Trash2 size={15}/>{t('移除主机', 'Remove host')}</button>}
        {host && confirmRemove && <button type="button" disabled={busy} onClick={() => void task(async () => {
          await bridge.removeHost(host.id); await onRemoved();
        })}>{t('确认移除主机', 'Confirm remove host')}</button>}
        {probe && <button type="button" disabled={busy} onClick={() => void inspect()}>{t('重新检查密钥', 'Recheck host key')}</button>}
        {probe && <button type="button" disabled={busy || !matches} onClick={() => void testConnection()}><Plug size={15}/>
          {testing ? t('测试中…', 'Testing…') : t('测试连接', 'Test connection')}</button>}
        <button type="submit" className="primary" disabled={busy || (Boolean(probe) && !matches)}><ShieldCheck size={16}/>
          {inspecting ? t('正在检查密钥…', 'Checking key…') : probe ? t('保存主机', 'Save host') : t('检查主机密钥', 'Inspect host key')}</button>
      </div>
    </form>
  </section>;
}

export function SshSettings({ workspace, bridge, language, target }: {
  workspace: Workspace; bridge: SshWorkspaceBridge; language: Language; target?: SshSettingsTarget;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [selected, setSelected] = useState(target?.hostId ?? workspace.route.hostId);
  const [editor, setEditor] = useState<'new' | 'edit' | undefined>(target?.edit ? 'edit' : undefined);
  const [browse, setBrowse] = useState(target?.browseConnection);
  const host = workspace.hosts.find(item => item.id === selected) ?? (target && selected === target.hostId ? undefined : workspace.hosts[0]);
  const device = host && workspace.devices.get(host.id);
  const connection = device?.connection;
  const pending = Boolean(device?.connecting || device?.retry);
  const choose = (id: string) => { setSelected(id); setBrowse(undefined); setEditor(undefined); };
  const editing = editor === 'edit' && host?.id === selected && !connection && !pending;
  return <section className="ssh-settings" aria-label={t('SSH 连接', 'SSH connections')}>
    {editor === 'new' || editing ? <HostEditor bridge={bridge} host={editing ? host : undefined} language={language}
      onClose={() => choose(host?.id ?? '')}
      onSaved={async value => { await workspace.refreshHosts(); choose(value.id); }}
      onRemoved={async () => { await workspace.refreshHosts(); choose(''); }}/> : <>
      <div className="section-heading">
        <h3>{t('SSH 连接', 'SSH connections')}</h3>
        <button type="button" onClick={() => setEditor('new')}><Plus size={15}/>{t('添加 SSH 主机', 'Add SSH host')}</button>
      </div>
      {!workspace.hosts.length ? <p className="muted">{t('暂无已保存的主机', 'No saved hosts')}</p> :
        <div className="ssh-host-choice">
          <WorkspaceSelect aria-label={t('SSH 主机', 'SSH host')} value={host?.id ?? ''} onChange={event => choose(event.target.value)}>
            {!host && <option value="">{t('选择主机', 'Choose a host')}</option>}
            {workspace.hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </WorkspaceSelect>
          {!connection && host && !pending && <ToolButton label={t('编辑 SSH 主机', 'Edit SSH host')}
            onClick={() => { setSelected(host.id); setEditor('edit'); }}><Pencil size={15}/></ToolButton>}
        </div>}
      {host && <>
        <div className="resource-row">
          <div><strong>{host.username}@{host.hostname}:{host.port}</strong>
            <small className="ssh-status" role="status" data-connected={!!connection && !device?.stale}>
              <i aria-hidden="true"/>{pending && device?.lost ? t('正在重连', 'Reconnecting') :
                device?.error ? t('需检查', 'Check connection') : pending || connection && device?.stale
                ? t('连接中', 'Connecting') : connection ? t('已连接', 'Connected') : t('未连接', 'Disconnected')}
            </small></div>
          {connection || pending ? <button onClick={() => void workspace.disconnect(host.id, connection?.id)}>
            <Unplug size={15}/>{connection ? t('断开主机', 'Disconnect host') : device?.retry || device?.lost
              ? t('取消重连', 'Cancel reconnect') : t('取消连接', 'Cancel connection')}</button> :
            <button className="primary" onClick={() => void workspace.connect(host.id)}><Plug size={15}/>
              {needsHostStart(device) ? t('启动并连接', 'Start and connect') : t('连接主机', 'Connect host')}</button>}
        </div>
        {device?.error && <div className="ssh-settings-error" role="alert"><AlertCircle size={16}/>
          <span>{errorText(device.error, language)}</span>
          <ToolButton label={t('关闭提示', 'Dismiss')} onClick={() => workspace.dismissDeviceError(host.id)}><X size={15}/></ToolButton>
        </div>}
        <SshDeviceSetup key={connection?.id ?? host.id} workspace={workspace} bridge={bridge} host={host}
          browseOnOpen={!!browse && browse === connection?.id} zh={language === 'zh'}/>
      </>}
    </>}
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

function SshConversation({ workbench, active, language, interfaceSettings, newSession, openImage }: { workbench: SshWorkbench; active: boolean; newSession: React.ReactNode; openImage: OpenConversationImage;
  language: Language; interfaceSettings: InterfacePreferences }) {
  const { workspace, scroll, turns, pauseFollow } = workbench;
  const { state, fresh, connection, pending, opening, scope, draft, setDraft, run, report } = workspace;
  const [reviewOpen, setReviewOpen] = useState(false);
  const [references, setReferences] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [risk, setRisk] = useState<string>();
  const depth = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const { files, setFiles, quotes, setQuotes } = workspace;
  const [focusedQuoteId, setFocusedQuoteId] = useState<string | null>(null);
  const drafts = useMemo(() => new Map<string, QuestionDraft>(), [connection?.id, state?.turnId]);
  const touchY = useRef<number | undefined>(undefined);
  const intent = useRef<ScrollIntent | undefined>(undefined);
  const follow = useRef(!workspace.reading.has(scope));
  const [away, setAway] = useState(!follow.current);
  const onIntent = useCallback((direction: ScrollIntent) => {
    if (direction !== 'tail' && scroll.current && scroll.current.scrollHeight <= scroll.current.clientHeight) return;
    intent.current = direction;
    if (direction !== 'forward') {
      follow.current = direction === 'tail';
      setAway(!follow.current);
    }
  }, [scroll]);
  useLayoutEffect(() => {
    pauseFollow.current = () => onIntent('backward');
    return () => { pauseFollow.current = null; };
  }, [pauseFollow, onIntent]);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const busy = sshTurnBusy(state);
  const usable = Boolean(active && connection && state?.mounted && !state.session.archived && fresh && !opening);
  const submitting = pending?.intent.kind === 'submit' && pending.result !== 'uncertain';
  const metrics = submitting && !busy ? undefined : state?.performance;
  const receivedAt = useMemo(() => performance.now(), [metrics]);
  const [clock, setClock] = useState(receivedAt);
  const timing = usable && busy && !!metrics && !metrics.finished;
  useEffect(() => {
    if (!timing) return;
    const timer = setInterval(() => setClock(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [timing]);
  const elapsed = metrics && metrics.elapsedMs + (timing ? Math.max(0, clock - receivedAt) : 0);
  const runPerformance = metrics ? { ...metrics, startedAt: 0, finishedAt: metrics.finished ? metrics.elapsedMs : undefined } : null;
  const operating = Boolean(pending || collecting);
  const queue = state?.queue ?? [];
  const canQueue = usable && busy && !!state?.controls && !operating;
  const hasContent = !!draft.trim() || files.length > 0 || quotes.length > 0;
  const showStop = (busy || workspace.stopAvailable) && !(canQueue && hasContent);
  const canSend = usable && !operating && !busy && state?.status !== 'starting';
  const selected = state?.nextModel ?? state?.model;
  const model = state?.models?.find(item => item.provider === selected?.provider && item.id === selected.id);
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
  const modes = state?.controls?.modes ?? { plan: true };
  const configureMode = async (mode: LaunchMode, enabled: boolean) => {
    if (!state?.controls && mode === 'plan') return run({ kind: 'plan', enabled });
    return run({ kind: 'configure', setting: { type: 'launch', mode, enabled } });
  };
  const goalAction = async (action: string, value?: unknown) => {
    if (state?.launch?.goal) await run({ kind: 'configure', setting: { type: 'goal', goalId: state.launch.goal.id, action, value } });
  };
  const riskScope = JSON.stringify([connection?.id, state?.turnId, state?.permission]);
  const copy = fullAccessRiskCopy(language);
  useEffect(() => {
    if (!risk) return;
    if (risk !== riskScope || !canSend) { setRisk(undefined); return; }
    const timer = setTimeout(() => setRisk(undefined), 120000);
    return () => clearTimeout(timer);
  }, [risk, riskScope, canSend]);
  const add = (added: SshDraftAttachment[]) => {
    if (!added.length || !workspace.isSelected(workspace.route.hostId, connection?.id)) return false;
    const next = [...files, ...added];
    if (next.length > MAX_ATTACHMENTS || imageBatchTooLarge(next.flatMap(item => item.kind === 'image' ? [item.content] : []))) {
      report(t('最多 10 个附件，图片合计不能超过 20 MiB。', 'Up to 10 attachments and 20 MiB of images.'));
      return false;
    }
    setFiles(next);
    return true;
  };
  const canAttach = usable && !!state?.controls && !operating && !shownApproval;
  const canQuote = usable && !operating && !shownApproval && !workbench.expanded;
  const focusComposer = () => { if (root.current) composerInput(root.current)?.focus({ preventScroll: true }); };
  const sentFrom = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!usable || shownApproval || workbench.expanded || sentFrom.current !== scope) sentFrom.current = null;
    if (operating || !sentFrom.current) return;
    // A temporarily read-only editor can lose focus while awaiting the SSH receipt.
    if (document.activeElement === document.body) focusComposer();
    sentFrom.current = null;
  }, [scope, usable, shownApproval, workbench.expanded, operating]);
  const removeQuote = (id: string) => setQuotes(current => current.filter(item => item.id !== id));
  const annotate = (id: string, annotation: string) => setQuotes(quotes.map(item => item.id === id ? { ...item, annotation } : item));
  const addQuote = (quote: ChatQuote) => {
    if (!canQuote) return false;
    const existing = quotes.find(item => sameQuoteSelection(item, quote));
    if (existing) {
      if (quote.annotation) {
        const merged = [existing.annotation, quote.annotation].filter(Boolean).join('\n');
        if (merged.length > MAX_ANNOTATION_LENGTH) {
          report(t('这段引用的批注过长，请在引用预览中编辑', 'This annotation is too long; edit it in the quote preview'));
          return false;
        }
        annotate(existing.id, merged);
      }
      return true;
    }
    if (quotes.length >= MAX_QUOTES || quote.text.length > MAX_QUOTE_LENGTH) {
      report(t('引用过多或内容过长，请选取较短的片段', 'Too many quotes or too much content; select a shorter excerpt'));
      return false;
    }
    setQuotes([...quotes, quote]);
    return true;
  };
  const revealQuote = (quote: ChatQuote) => {
    const index = quote.entryId ? state?.messages.findIndex(item => item.entryId === quote.entryId) : quote.messageIndex;
    if (index === undefined || index < 0 || !scroll.current) {
      report(t('原文已不在近期记录中。', 'The source is no longer in the recent transcript.'));
      return;
    }
    onIntent('backward');
    const mounted = mountTranscriptMessage(scroll.current, index);
    const selector = `[data-message-index="${index}"]`;
    const diagram = quote.diagramIndex === undefined ? undefined
      : [...scroll.current.querySelectorAll<HTMLElement>(`.response-text${selector}, .message.user${selector}`)]
        .map(element => findQuotedDiagram(element, quote)).find(Boolean);
    (diagram ?? scroll.current.querySelector(selector))?.scrollIntoView({ block: 'center',
      behavior: mounted || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    diagram?.querySelector<HTMLElement>('[data-quote-diagram]')?.focus({ preventScroll: true });
  };
  const collect = async (dropped?: File[]) => {
    const ssh = window.desktop?.ssh;
    if (!canAttach || !ssh || !window.desktop || !state || !connection) return false;
    const target = { epoch: connection.epoch, projectId: state.session.projectId, sessionId: state.session.id };
    setCollecting(true);
    try {
      return add(dropped ? await importComposerFiles({
        importFile: file => ssh.importFile(connection.id, target, file), importClipboardImage: window.desktop.importClipboardImage,
      }, dropped, files.length, language) : await ssh.chooseAttachments(connection.id, target));
    } catch { report(t('无法添加附件，请检查文件格式、大小和可用性。', 'Check the attachment format, size and availability.')); return false; }
    finally { setCollecting(false); }
  };
  const catalog = state?.controls?.commands;
  const openPicker = (action: 'model' | 'permissions' | 'mcp') => {
    if (action === 'mcp') return workbench.reveal(action);
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLButtonElement>(action === 'model' ? '.model-effort-trigger' : '.permission-picker .permission-trigger')?.click());
  };
  const send = () => {
    const message = draft.trim();
    if (!canSend && !canQueue) return;
    if (!hasContent && canQueue && queue[0] && !queue[0].retry && !queue[0].sending && !approval) {
      void run({ kind: 'configure', setting: { type: 'queue', action: 'queue_steer', id: queue[0].id, version: queue[0].version } });
      return;
    }
    if (!hasContent) return;
    if (message.startsWith('/') && !files.length && !quotes.length) {
      const command = message.slice(1);
      if (command === 'model' && state?.models?.length || command === 'permissions' && canSend) { setDraft(''); openPicker(command); return; }
      if (catalog?.some(c => c.name === command && c.source === 'desktop')) {
        if (command === 'status' || command === 'usage' || command === 'mcp' || command === 'todos' || command === 'subagents') {
          setDraft(''); workbench.reveal(command); return;
        }
        if (command === 'skills') {
          setDraft('/skill:');
          requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus());
          return;
        }
      }
      const compact = /^compact(?:\s+([\s\S]*))?$/u.exec(command);
      if (canSend && compact && catalog?.some(c => c.name === 'compact')) {
        void run({ kind: 'configure', setting: { type: 'compact', instructions: compact[1] ?? '' }, draft: message });
        return;
      }
      if (canSend && (command === 'plan' || command === 'goal' || command === 'ultracode' || command === 'review')) {
        if (modes[command]) {
          const enabled = command === 'plan' ? !state?.launch?.plan : !state?.launch?.[`${command}Armed`];
          if (state?.controls) void run({ kind: 'configure', setting: { type: 'launch', mode: command, enabled }, draft: message });
          else { setDraft(''); void configureMode(command, enabled); }
          return;
        }
      }
    }
    if (files.some(item => item.kind === 'image') && !model?.input?.includes('image')) {
      report(t('请切换到支持图片的远端模型。', 'Choose a remote model with image input.')); return;
    }
    if (root.current && document.activeElement === composerInput(root.current)) sentFrom.current = scope;
    onIntent('tail'); void run({ kind: 'submit', message, queue: canQueue });
  };
  const stopLabel = t('停止任务', 'Stop task');
  const sendLabel = canQueue ? t('加入队列', 'Queue message') : t('发送消息', 'Send message');
  const restricted = t('此宿主仅支持请求批准', 'This host supports Ask only');
  const lastUser = state?.messages.slice().reverse().find(item => item.role === 'user');
  const hasHistory = !!state?.messages.length;
  const reading = !!connection && !workspace.readIssue && (!fresh || opening) && !state?.mounted;
  const restore = connection && fresh && state && !state.mounted && state.error !== unsavedTranscript &&
    !opening && !pending && !busy && state.status !== 'starting' && (
      <div className={hasHistory ? 'ssh-notice' : 'ssh-empty ssh-history-restore'} role="status">
        <span>{state.session.archived ? t('此会话已归档。', 'This session is archived.')
          : t('打开会话只会加载聊天记录，不会继续上次的任务。', 'Opening this conversation loads its history without resuming the last task.')}</span>
        <button type="button" onClick={() => workspace.selectSession({
          hostId: workspace.route.hostId, projectId: state.session.projectId, sessionId: state.session.id,
        }, !!state.session.archived)}>{state.session.archived ? t('查看记录', 'View history') : t('打开会话', 'Open conversation')}</button>
      </div>
    );
  return <div className="main-content ssh-conversation" ref={root}
    onDragEnter={event => { if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault(); if (canAttach) { depth.current++; setDragging(true); }
    } }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none'; } }}
    onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); }}
    onDrop={event => {
      event.preventDefault(); event.stopPropagation(); depth.current = 0; setDragging(false);
      if (event.dataTransfer.files.length) void collect(Array.from(event.dataTransfer.files));
    }}>
    {hasHistory && restore}
    <ConversationShell scroll={scroll} touchY={touchY} turns={turns} language={language}
      messageCount={state?.messages.length ?? 0} onIntent={onIntent}>
    <div ref={scroll} className="conversation" id="ssh-conversation-scroll" aria-label={t('远端会话记录', 'Remote conversation transcript')}
      aria-busy={reading} onScroll={event => {
        const target = event.currentTarget;
        const distance = target.scrollHeight - target.clientHeight - target.scrollTop;
        follow.current = followAfterScroll(follow.current, distance, intent.current);
        setAway(!follow.current && target.scrollHeight > target.clientHeight);
      }}>
      {state?.truncated && <p className="ssh-history-limit muted" role="status">{t('仅显示近期记录。完整记录保留在主机。', 'Showing recent messages. The host retains the full transcript.')}</p>}
      {!hasHistory && restore}
      {!hasHistory && reading && <div className="session-reading-placeholder" aria-hidden="true"><span/><span/><span/></div>}
      {usable && state?.turnId === null && !hasHistory && !busy && !submitting && newSession}
      <div className="messages">
        {!!state?.messages.length && <ConversationMessages messages={state.messages} platform={connection?.platform ?? 'linux'} language={language}
          awaitingToolCalls={permission ? [permission.callId] : undefined} busy={busy && usable} interfaceSettings={interfaceSettings}
          canEdit={false} openImage={openImage} edit={async () => {}} branch={noAction} onOpenSubagent={noAction} onError={report}
          onQuoteDiagram={canQuote ? anchor => {
            const quote = captureDiagramQuote(scroll.current, anchor);
            if (quote && addQuote(quote)) focusComposer();
          } : undefined}
          onLayoutChange={followTail}/>}
        {usable && (busy || submitting || state?.launch?.goal || state?.launch?.plan && !state.launch.planArmed) && <div className="working" role="status">
          {(busy || submitting) && <WorkingIndicator language={language} mode={approval ? 'waiting' : metrics?.phase ?? 'executing'}
            elapsedMs={timing ? elapsed : undefined}>
            <span className="working-label">{approval ? t('等待你的确认', 'Awaiting your decision')
              : metrics?.phase === 'thinking' ? t('正在思考', 'Thinking')
              : metrics?.phase === 'responding' ? t('等待响应', 'Awaiting response') : t('正在阶跃', 'Working')}</span>
          </WorkingIndicator>}
          {state?.launch && <LaunchStatus language={language} placement="pulse" disabled={operating}
            state={{ ...state.launch, plan: state.launch.plan && !state.launch.planArmed, goalArmed: false, reviewArmed: false }}
            turnUltracode={state.launch.ultracodeTurn} onAction={goalAction} onMode={configureMode}/>}
        </div>}
      </div>
    </div>
    </ConversationShell>
    <SelectionToolbar root={scroll} scope={scope} language={language} enabled={canQuote} focusComposer={focusComposer}
      onError={report} onQuote={quote => {
        if (!addQuote(quote)) return false;
        if (scroll.current && scroll.current.scrollHeight - scroll.current.clientHeight - scroll.current.scrollTop > 1) onIntent('backward');
        return true;
      }}/>
    <QuoteAnnotations root={scroll} scope={scope} language={language} quotes={canQuote ? quotes : []}
      remove={removeQuote} annotate={annotate} focusedId={focusedQuoteId}/>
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
        <ComposerContextBar queued={!!queue.length}>
          <div className="ssh-quote-slot" inert={!canQuote}>
          <QuotePreview language={language} quotes={quotes} active={canQuote} onHighlight={setFocusedQuoteId}
            reveal={revealQuote} remove={removeQuote} annotate={annotate} clear={() => setQuotes([])}/>
          </div>
          <QueuePreview messages={queue} language={language} connected={usable} disabled={!usable || operating || !!approval}
            onOpenChange={noAction} onAction={(action, row, text) => run({ kind: 'configure',
              setting: { type: 'queue', action, id: row.id, version: row.version, text,
                retryUnknown: action === 'queue_steer' && row.retry === 'unknown' } })}/>
          {workspace.uploading && <ComposerPreparationStatus active label={t('正在传输附件', 'Uploading attachments')}/>}
          {hasHistory && away && <ScrollToBottomButton language={language} onClick={() => { onIntent('tail'); followTail(); }}/>}
        </ComposerContextBar>
        <ComposerMenu scope={scope} language={language} disabled={!usable || operating} draft={draft} setDraft={setDraft}
          referencesOpen={references} setReferencesOpen={setReferences} messages={state?.messages ?? []}
          remote={{ model: !!state?.models?.length, search: async query => {
            if (!state?.controls || !workspace.project || !connection || !window.desktop?.ssh) return [];
            return window.desktop.ssh.call(connection.id, 'file.search', { epoch: connection.epoch, projectId: workspace.project.id, query });
          }, attach: path => add([{ kind: 'remote', name: path.split('/').at(-1)!, path }]) }}
          inspectProjectInstructions={catalog && state && connection ? () => window.desktop!.ssh!.call(connection.id, 'session.commands',
            { epoch: connection.epoch, projectId: state.session.projectId, sessionId: state.session.id }) : undefined}
          commands={[...Object.entries(modes).flatMap(([name, enabled]) => enabled ? [{ name, source: 'extension' }] : []), ...catalog ?? []]}
          canAddFiles={canAttach && files.length < MAX_ATTACHMENTS} permissionsSupported={canSend}
          onFiles={collect} onQuote={(index, text) => {
            const item = state?.messages[index];
            return !!item && addQuote({ id: crypto.randomUUID(), messageIndex: index, entryId: item.entryId,
              role: item.role === 'user' ? 'user' : 'assistant', text, markdown: text, startOffset: 0, endOffset: text.length });
          }} onAction={openPicker}>
        <div className={`composer${dragging && canAttach ? ' composer-file-drop' : ''}`}>
          <ComposerAttachments items={files} language={language} destination={workspace.host?.label} openImage={openImage}
            disabled={operating} onRemove={(_, index) => setFiles(files.filter((_, i) => i !== index))}/>
          <ComposerInput key={scope} label={t('消息', 'Message')} placeholder={usable ? t('你想做什么？', 'What would you like to work on?') :
            t('远端会话只读', 'Remote session is read-only')} value={draft} language={language}
            disabled={!usable || operating} onChange={setDraft} onPaste={event => {
              if (event.clipboardData.files.length) { event.preventDefault(); event.stopPropagation(); void collect(Array.from(event.clipboardData.files)); }
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault(); send();
            }}/>
          <div className="composer-tools">
            <IconButton title={t('添加附件', 'Add attachments')} disabled={!canAttach} aria-expanded={references}
              onClick={() => setReferences(value => !value)}><Plus size={17}/></IconButton>
            <PermissionPicker preset={state?.permission ?? 'ask'} language={language} disabled={!canSend && !approval} supported={canSend}
              presetRestrictions={state?.controls?.permissions ? undefined : { 'full-access': restricted, 'approve-for-me': restricted }}
              onSelect={async preset => {
                if (preset === 'full-access') setRisk(riskScope);
                else await run({ kind: 'configure', setting: { type: 'permission', preset } });
              }}
              launch={state?.launch} launchSupported={modes} onLaunch={configureMode}
              onReview={approval && canRespond && !plan && !feedback && !question ? () => setReviewOpen(true) : undefined}/>
            {state?.launch && !approval && <LaunchStatus language={language} disabled={!canSend} onMode={configureMode} onAction={goalAction}
              state={{ plan: Boolean(state.launch.planArmed), goalArmed: state.launch.goalArmed, ultracode: Boolean(state.launch.ultracodeArmed),
                reviewArmed: state.launch.reviewArmed }}/>}
            {approval && canRespond && (plan || feedback || question) && <AttentionHighlight variant="content"><button type="button"
              className={`permission-trigger permission-review${plan || feedback ? ' plan-review-trigger' : question ? ' question-review-trigger' : ''}`}
              aria-expanded={reviewOpen} onClick={() => setReviewOpen(value => !value)}>
              <ClipboardCheck size={15}/><span>{plan || feedback ? t('批阅计划', 'Review plan') : question ? t('回答问题', 'Answer questions') :
                t('处理审批', 'Review approval')}</span>
            </button></AttentionHighlight>}
            <div className="spacer"/>
            <ContextRing usage={state?.contextUsage} language={language}/>
            {(state?.status === 'failed' || state?.status === 'interrupted') && lastUser && !hasContent &&
              <IconButton title={t('恢复上条消息到输入框', 'Restore last message to composer')} disabled={!canSend}
                onClick={() => {
                  const text = messageText(lastUser);
                  const attached = attachmentPresentation(text);
                  const body = attached?.draft ?? text;
                  const restored = quotePresentation(body);
                  setDraft(restored?.draft ?? body);
                  if (restored) setQuotes(restored.quotes.map(item => ({ ...item, id: crypto.randomUUID(), messageIndex: -1 })));
                  if (attached || Array.isArray(lastUser.content) && lastUser.content.some(b => b.type === 'image'))
                    report(t('已恢复文字，请重新选择附件。', 'Text restored. Select attachments again.'));
                }}><RotateCcw size={15}/></IconButton>}
            {state?.models?.length ? <ModelEffortPicker key={scope} models={state.models} model={model}
              language={language} disabled={!usable || operating} pending={!!state.nextModel}
              level={state.nextModel?.level ?? state.thinkingLevel} levels={model?.thinkingLevels ?? []}
              onModel={item => run({ kind: 'model', provider: item.provider, modelId: item.id })}
              onEffort={async level => { if (model) await run({ kind: 'model', provider: model.provider, modelId: model.id, level }); }}/>
              : <small className="ssh-model" title={workspace.host?.label}>{t('远端', 'Remote')} · {state?.model
                ? `${state.model.provider} / ${state.model.id}` : t('主机配置', 'Host profile')}</small>}
            <ComposerAction title={showStop ? stopLabel : sendLabel} mode={showStop ? 'stop' : canQueue ? 'queue' : 'send'}
              disabled={showStop ? !usable || !workspace.stopAvailable : !(canSend || canQueue) || !hasContent}
              onClick={event => {
                if (showStop) { void run({ kind: 'stop' }); return; }
                if (document.activeElement === event.currentTarget) focusComposer();
                send();
              }}/>
          </div>
        </div>
        </ComposerMenu>
        {interfaceSettings.performanceVisible && <PerformanceBar run={runPerformance} language={language} now={elapsed ?? 0}
          connected={!!connection && !!state?.mounted}/>}
    </ComposerFrame>
    {risk === riskScope && canSend && createPortal(<dialog className="small-dialog ssh-risk" aria-label={copy.title}
      ref={el => { if (el && !el.open) { el.showModal(); el.querySelector('button')?.focus(); } }}
      onCancel={() => setRisk(undefined)}>
      <h2>{copy.title}</h2><p>{workspace.host?.label} · {workspace.project?.name}</p>
      <p className="full-access-risk-message"><ShieldAlert size={20}/>{copy.message}</p>
      <div className="button-row"><button onClick={() => setRisk(undefined)}>{copy.labels[2]}</button>
        <button onClick={() => { setRisk(undefined); void run({ kind: 'configure', setting: { type: 'permission', preset: 'full-access', confirmed: true } }); }}>
          {copy.labels[0]}</button></div>
    </dialog>, document.body)}
    <ConversationScrollThumb scrollRef={scroll} scrollId="ssh-conversation-scroll" sessionId={scope} language={language}
      messageCount={state?.messages.length ?? 0} onScrollIntent={onIntent}/>
  </div>;
}

function RemoteFolderIcon({ expanded = false, size = 15 }: { expanded?: boolean; size?: number }) {
  const Icon = expanded ? FolderOpen : Folder;
  return <span className="ssh-folder-icon" aria-hidden="true" style={{ width: size, height: size }}>
    <Icon size={size}/><Globe size={Math.round(size * .6)} strokeWidth={2.4}/>
  </span>;
}

export function SshSettingsIcon({ size }: { size: number }) {
  return <RemoteFolderIcon size={size} expanded/>;
}

type SshRowLabels = {
  state: SessionLabelState; labels: ReadonlyMap<string, SessionLabel>; filter: string;
  context: (menu: SidebarContextMenu) => void;
};
export function sshSidebarRows(workbench: SshWorkbench, active: boolean, language: Language, search: string,
  state: SessionLabelState, filter: string, context: SshRowLabels['context'],
  show: () => void, manage: (target: SshSettingsTarget) => void) {
  const { workspace } = workbench;
  const tags = { state, filter, context, labels: new Map(allSessionLabels(state).map(label => [label.id, label])) };
  const query = search.trim().toLowerCase();
  const matches = sessionMatcher(query);
  const lang = (zh: string, en: string) => language === 'zh' ? zh : en;
  const rows = new Map<string, { host: SshHost; row: SidebarProject; project: SshCatalog[number]; status: string; phase: string }>();
  const devices = workspace.hosts.map(host => {
    const device = workspace.devices.get(host.id);
    const phase = device?.connecting || device?.retry ? 'connecting' : device?.error ? 'error'
      : device?.connection ? device.stale ? 'connecting' : 'online' : 'offline';
    const status = phase === 'connecting' ? lang('连接中', 'Connecting') : phase === 'error' ? lang('需检查', 'Check connection')
      : phase === 'online' ? lang('已连接', 'Connected') : lang('离线', 'Offline');
    const projects = workspace.sidebar.projects.filter(row => row.hostId === host.id);
    for (const row of projects) {
      if (row.hidden) continue;
      const catalog = device?.catalog?.find(project => project.id === row.id)?.sessions ?? [];
      const name = row.alias ?? row.name;
      const fields = [host.label, name, row.cwd];
      const sessions = query || filter ? catalog.filter(item => !item.archived &&
        (!filter || sessionLabelIds(state, sshLabelKey({ hostId: host.id, projectId: row.id, sessionId: item.id }))?.includes(filter)) &&
        matches([...fields, sshSessionTitle(item, language)])) : catalog;
      if (!sessions.length && (filter || query && !matches(fields))) continue;
      rows.set(row.key, { host, row, project: { id: row.id, cwd: row.cwd, name, sessions }, status, phase });
    }
    if (filter || projects.length || query && !matches([host.label])) return null;
    return <div key={host.id} className="ssh-device" data-ssh-device={host.id} data-connection={phase}>
      <div className="workspace-heading">
        <button className="workspace-toggle" type="button" data-tooltip={`${host.username}@${host.hostname}:${host.port}`} onClick={() => manage({ hostId: host.id })}>
          <Globe size={15}/><span>{host.label}</span><small>{status}</small>
        </button>
      </div>
    </div>;
  });
  return { devices, render(id: string, onKeyDown: (event: React.KeyboardEvent) => void, classes: string) {
    const entry = rows.get(id);
    return entry && <div key={id} className="ssh-device" data-ssh-device={entry.host.id} data-connection={entry.phase}>
      <RemoteProject {...entry} workbench={workbench} active={active} query={query} tags={tags} show={show}
        language={language} onKeyDown={onKeyDown} classes={classes}/>
    </div>;
  } };
}

function RemoteProject({ workbench, host, project, active, query, tags, show, language, status, row, onKeyDown, classes }: {
  workbench: SshWorkbench; host: SshHost; project: SshCatalog[number]; active: boolean; query: string; show: () => void; language: Language;
  status: string; row: SidebarProject; tags: SshRowLabels; onKeyDown: (event: React.KeyboardEvent) => void; classes: string;
}) {
  const { workspace, projectMenu, setProjectMenu } = workbench;
  const closed = row.collapsed;
  const close = (collapsed: boolean) => workspace.sidebar.change(row.key, { collapsed });
  const [limit, setLimit] = useState(initialRows);
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState('');
  const current = active && workspace.route.hostId === host.id && workspace.route.projectId === project.id;
  const device = workspace.devices.get(host.id);
  const route = { hostId: host.id, projectId: project.id };
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const searching = Boolean(query || tags.filter);
  const expanded = !closed || searching;
  const filtered = archived || searching ? project.sessions : project.sessions.filter(item => !item.archived);
  const online = device?.connection && !device.stale && !device.error;
  const { items, hidden, firstHidden, nextLimit, canCollapse } = sessionPage(filtered, limit, searching,
    item => current && workspace.route.sessionId === item.id || !!(online && item.activity));
  const count = project.sessions.length;
  const countLabel = device?.catalog ? ` · ${t(`${count} 个会话`, `${count} ${count === 1 ? 'session' : 'sessions'}`)}` : '';
  const description = `${host.label}${countLabel}\n${status}\n${project.cwd}`;
  const menuOpen = projectMenu?.target?.hostId === host.id && projectMenu.target.projectId === project.id;
  const openMenu = (trigger: HTMLButtonElement) => setProjectMenu({ trigger, target: { ...route, connectionId: device?.connection?.id } });
  return <section className={classes} data-ssh-project={project.id} aria-label={`${host.label}: ${project.cwd}`}
    data-reorder-id={row.key} data-reorder-kind="workspace" data-reorder-title={project.name}
    data-reorder-group={row.pin !== undefined ? '__pinned__' : '__projects__'}>
    <div className={`workspace-heading${current ? ' current' : ''}`} onContextMenu={event => {
      event.preventDefault(); event.stopPropagation();
      const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
      if (trigger) openMenu(trigger);
    }}>
      <button className="workspace-toggle" type="button" aria-expanded={expanded} aria-description={description}
        onKeyDown={onKeyDown} aria-keyshortcuts={searching ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
        data-tooltip={`${project.name}\n${description}\n${host.username}@${host.hostname}:${host.port}`} data-tooltip-side="right"
        aria-disabled={searching || undefined} onClick={() => { if (!searching) close(!closed); }}>
        <RemoteFolderIcon expanded={expanded}/><span><SessionSearchText text={project.name} query={query}/></span>
      </button>
      <span className="ssh-project-host">
        <span><SessionSearchText text={host.label} query={query}/></span><i role="img" aria-label={status}/>
      </span>
      <ToolButton label={t(`在 ${host.label} 的 ${project.name} 新建会话`, `New session in ${host.label}: ${project.name}`)}
        disabled={!online || workspace.opening} onClick={() => { close(false); show(); void workspace.open(undefined, route); }}>
        <Plus size={15}/></ToolButton>
      <IconButton title={t('更多操作', 'More actions')} aria-haspopup="menu" aria-expanded={menuOpen}
        onClick={event => openMenu(event.currentTarget)}><MoreHorizontal size={15}/></IconButton>
    </div>
    <div className="workspace-disclosure" aria-hidden={!expanded} inert={!expanded}><div className="workspace-sessions">
      {items.map(item => {
        const title = sshSessionTitle(item, language);
        const selected = current && workspace.route.sessionId === item.id;
        const activity = online && item.activity;
        const status = activity === 'waiting' ? t('等待审批', 'Waiting for approval') : t('运行中', 'Running');
        const target = { ...route, sessionId: item.id };
        const id = sshLabelKey(target);
        const { description, gutter } = sessionLabelPresentation(sessionLabelIds(tags.state, id), tags.labels, language,
          activity && <i className={`session-activity ${activity}`} role="img" aria-label={status} title={status}/>);
        const context = (trigger: HTMLButtonElement, x?: number, y?: number) => {
          const rect = trigger.getBoundingClientRect();
          tags.context({ type: 'ssh-session', id, target, trigger, x: x || rect.right, y: y || rect.bottom,
            rename: () => setEditing(item.id) });
        };
        return <div key={item.id} className={`session-row${selected ? ' selected' : ''}`} data-ssh-session={item.id}
          onContextMenu={event => {
            event.preventDefault(); event.stopPropagation();
            context(event.currentTarget.querySelector<HTMLButtonElement>('button')!, event.clientX, event.clientY);
          }}>
          <button aria-current={selected ? 'page' : undefined} aria-description={description} type="button" onClick={() => { show(); workspace.selectSession(target); }}>
            {gutter}
            {item.archived && <Archive size={13}/>}
            <span title={query ? `${title}\n${host.label}\n${project.cwd}` : undefined}><SessionSearchText text={title} query={query}/></span>
          </button>
          <IconButton title={t('更多操作', 'More actions')} aria-haspopup="menu"
            onClick={event => context(event.currentTarget)}><MoreHorizontal size={15}/></IconButton>
          {editing === item.id && createPortal(<dialog className="small-dialog ssh-rename" aria-label={t('重命名会话', 'Rename session')}
            onCancel={() => setEditing('')} ref={el => { if (el && !el.open) { el.showModal(); el.querySelector('input')?.select(); } }}>
            <form onSubmit={event => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get('name')).trim();
              if (name) { setEditing(''); void workspace.organize(target, { name }); }
            }}>
              <h2>{t('重命名会话', 'Rename session')}</h2>
              <input name="name" aria-label={t('会话名称', 'Session name')} defaultValue={title} maxLength={200} required pattern=".*\S.*"/>
              <div className="button-row"><button type="button" onClick={() => setEditing('')}>{t('取消', 'Cancel')}</button>
                <button className="primary" type="submit">{t('保存', 'Save')}</button></div>
            </form></dialog>, document.body)}
        </div>;
      })}
      {!items.length && <span className="workspace-empty">{!device?.catalog ? t('连接后查看会话', 'Connect to view sessions') : t('暂无会话', 'No sessions yet')}</span>}
      {(hidden > 0 || canCollapse) && <button type="button" className="session-page" data-more={hidden > 0}
        aria-description={hidden ? t(`再显示 ${Math.min(hidden, pageSize)} 条会话`, `Show ${Math.min(hidden, pageSize)} more sessions`) : undefined}
        onClick={event => {
          const button = event.currentTarget;
          setLimit(hidden ? nextLimit : initialRows);
          if (!event.detail && firstHidden) requestAnimationFrame(() => {
            if (document.activeElement === button) button.parentElement?.querySelector<HTMLButtonElement>(
              `[data-ssh-session="${CSS.escape(firstHidden)}"] > button`)?.focus({ preventScroll: true });
          });
        }}>{hidden ? t('展开显示', 'Show more') : t('收起显示', 'Show less')}</button>}
      {!searching && project.sessions.some(item => item.archived) && <button className="session-page" aria-expanded={archived}
        onClick={() => { setArchived(!archived); if (!archived) setLimit(count); }}>
        <Archive size={13}/>{archived ? t('隐藏已归档', 'Hide archived') : t('显示已归档', 'Show archived')}</button>}
    </div></div>
  </section>;
}

export function SshWorkspace({ onManage, workbench, active, language, interfaceSettings, onBack, onPin, onShow, onCopy, newSession, openImage }: {
  workbench: SshWorkbench;
  openImage: OpenConversationImage;
  newSession: React.ReactNode;
  onManage: (target: SshSettingsTarget) => void; active: boolean; language: Language; interfaceSettings: InterfacePreferences; onBack: () => void;
  onPin: (key: string) => void; onShow: () => void; onCopy: (path: string) => void;
}) {
  const { workspace } = workbench;
  const { host, route, projects, project, state, connection, connecting, pending, opening } = workspace;
  const lang = (zh: string, en: string) => language === 'zh' ? zh : en;
  const issue = !workspace.issue && (workspace.readIssue || (state?.error === unsavedTranscript
    ? lang('远端没有保存这次会话的记录，请新建会话。', unsavedTranscript) : state?.error));
  const connected = Boolean(connection);
  const { projectMenu, editTarget, setEditTarget } = workbench;
  const target = projectMenu?.target;
  const device = target && (workspace.devices.get(target.hostId) ?? {});
  const projectKey = target?.projectId && sshProjectKey(target.hostId, target.projectId);
  const selectedProject = workspace.sidebar.projects.find(row => row.key === projectKey && !row.hidden);
  const { projectDialog: dialog, setProjectDialog: setDialog } = workbench;
  const editing = dialog && workspace.sidebar.projects.find(row => row.key === dialog.key && !row.hidden);
  useLayoutEffect(() => {
    if (dialog && !editing) setDialog(undefined);
  }, [dialog, editing, setDialog]);
  const canCreate = device?.connection && !device.stale && !device.error && !opening;
  const editHost = editTarget && workspace.hosts.find(item => item.id === editTarget.hostId);
  const [disconnecting, setDisconnecting] = useState(false);
  useLayoutEffect(() => {
    if (editTarget && !disconnecting && (!editHost || workspace.devices.get(editTarget.hostId)?.connection?.id !== editTarget.connectionId))
      setEditTarget(undefined);
  }, [editTarget, editHost, disconnecting, workspace.devices, setEditTarget]);
  const projectAction = (action: string) => {
    if (!target || !device || device.connection?.id !== target.connectionId) return;
    const { hostId } = target;
    if (action === 'local') { onBack(); return; }
    if (action === 'disconnect') {
      if (device.connection) setEditTarget({ ...target, disconnectOnly: true });
      else void workspace.disconnect(hostId, target.connectionId);
      return;
    }
    if (action === 'connect') { void workspace.connect(hostId); return; }
    if (action === 'edit' && device.connection) { setEditTarget(target); return; }
    if (action === 'settings' || action === 'add' || action === 'edit') {
      onManage({ hostId, edit: action === 'edit', browseConnection: action === 'add' ? target.connectionId : undefined });
      return;
    }
    if (!selectedProject) return;
    const { key, id, cwd } = selectedProject;
    if (action === 'new' && canCreate) {
      workspace.sidebar.change(key, { collapsed: false });
      onShow();
      void workspace.open(undefined, { hostId, projectId: id });
    } else if (action === 'pin') onPin(key);
    else if (action === 'copy') onCopy(cwd);
    else if (action === 'rename' || action === 'hide') setDialog({ action, key });
  };
  const turnPending = workspace.acknowledgementAvailable
    ? lang('无法确认上次操作的结果。它可能已执行，系统不会自动重发。', 'The previous action may have run, but its outcome is unknown. Nothing will be replayed.')
    : pending?.epoch === connection?.epoch ?
    pending?.result === 'uncertain' ? lang('正在向主机核对上次操作，未自动重发。', 'Checking the last action with the host. Nothing has been replayed.') :
      lang('等待主机确认操作', 'Waiting for the host to confirm the action') :
    lang('上次操作未确认，未自动重发。', 'The last action was not confirmed or replayed.');
  return <FileOpeningContext.Provider value={workbench.files}><CommandCatalog.Provider value={state?.controls?.commands ?? emptyCommands}>
    <CommandContextUsage.Provider value={{ language, usage: state?.contextUsage }}><SessionReferenceTitles.Provider value={undefined}>
    {target && device && <AppMenu open commands anchor={workbench.menuAnchor} onClose={workbench.closeProjectMenu}
      label={target.projectId ? lang('远端项目操作', 'Remote project actions') : lang('SSH 连接操作', 'SSH connection actions')} onSelect={projectAction}
      items={[...(selectedProject ? [
        { id: 'new', label: lang('新建会话', 'New session'), icon: <Plus size={15}/>, disabled: !canCreate },
        { id: 'pin', label: selectedProject.pin === undefined ? lang('置顶项目', 'Pin project') : lang('取消置顶', 'Unpin project'),
          icon: selectedProject.pin === undefined ? <Pin size={15}/> : <PinOff size={15}/> },
        { id: 'rename', label: lang('重命名项目', 'Rename project'), icon: <Pencil size={15}/> },
        { id: 'copy', label: lang('复制远端路径', 'Copy remote path'), icon: <Copy size={15}/> },
      ] : []),
        ...(target.projectId && device.connection?.managed ? [{ id: 'add', label: lang('添加远端项目', 'Add remote project'), icon: <FolderPlus size={15}/>, separatorBefore: true }] : []),
        { id: 'settings', label: lang('管理设备', 'Manage device'), icon: <Settings2 size={15}/>, separatorBefore: !!selectedProject && !device.connection?.managed },
        ...(target.projectId ? [{ id: 'edit', label: lang('编辑连接…', 'Edit connection...'), icon: <Pencil size={15}/>, disabled: device.connecting || !!device.retry }] :
          [{ id: 'local', label: lang('返回本机工作区', 'Return to local workspace'), icon: <ArrowLeft size={15}/> }]),
        device.connection || device.retry || device.connecting
          ? { id: 'disconnect', label: device.connection ? lang('断开主机', 'Disconnect host') :
            device.retry || device.lost ? lang('取消重连', 'Cancel reconnect') : lang('取消连接', 'Cancel connection'), icon: <Unplug size={15}/> }
          : { id: 'connect', label: needsHostStart(device) ? lang('启动并连接', 'Start and connect') : lang('重新连接', 'Reconnect host'), icon: <Plug size={15}/> },
        ...(selectedProject ? [{ id: 'hide', label: lang('从侧栏移除', 'Remove from sidebar'), icon: <EyeOff size={15}/>, separatorBefore: true }] : [])]}/>}
    {dialog && editing && createPortal(<dialog className="small-dialog ssh-rename" role="dialog" aria-labelledby="ssh-project-title"
      onCancel={() => setDialog(undefined)} ref={el => { if (el && !el.open) { el.showModal(); el.querySelector('input')?.select(); } }}>
      <form onSubmit={event => {
        event.preventDefault();
        if (dialog.action === 'hide') workspace.sidebar.change(editing.key, { hidden: true });
        else {
          const alias = String(new FormData(event.currentTarget).get('name')).trim();
          workspace.sidebar.change(editing.key, { alias: !alias || alias === editing.name ? undefined : alias });
        }
        setDialog(undefined);
      }}>
        <h2 id="ssh-project-title">{dialog.action === 'hide' ? lang('从侧栏移除项目？', 'Remove project from sidebar?') : lang('重命名项目', 'Rename project')}</h2>
        <span className="ssh-project-location">{workspace.hosts.find(item => item.id === editing.hostId)?.label} · {editing.cwd}</span>
        {dialog.action === 'hide' ? <p>{lang('只隐藏本机侧栏中的项目，不会断开主机或删除远端文件和会话。可从「项目」旁的 + 恢复。',
          'Only hides this project here. The host, files and sessions are unchanged. Restore it from + beside Projects.')}</p> : <>
          <input name="name" aria-label={lang('项目显示名称', 'Project display name')} defaultValue={editing.alias ?? editing.name} placeholder={editing.name} maxLength={100}/>
          <small className="muted">{lang('仅更改本机显示名称，留空恢复原名。', 'Local display name only. Leave blank to reset.')}</small>
        </>}
        <div className="button-row"><button type="button" onClick={() => setDialog(undefined)}>{lang('取消', 'Cancel')}</button>
          <button className="primary" type="submit">{dialog.action === 'hide' ? lang('移除', 'Remove') : lang('保存', 'Save')}</button></div>
      </form>
    </dialog>, document.body)}
    {editTarget && editHost && createPortal(<dialog className="small-dialog ssh-risk" role="dialog" aria-label={editTarget.disconnectOnly ? lang('断开主机', 'Disconnect host') : lang('编辑连接', 'Edit connection')}
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={event => { event.preventDefault(); if (!disconnecting) setEditTarget(undefined); }}>
      <h2>{editTarget.disconnectOnly ? lang(`断开 ${editHost.label}？`, `Disconnect ${editHost.label}?`)
        : lang(`断开 ${editHost.label} 并编辑连接？`, `Disconnect ${editHost.label} to edit the connection?`)}</h2>
      <p>{lang('该主机下的所有项目都会断开，端口转发将关闭。远端宿主继续运行，其他主机不受影响。',
        'All projects on this host will disconnect and its port forwards will close. The host keeps running. Other hosts stay connected.')}</p>
      <div className="button-row">
        <button disabled={disconnecting} onClick={() => setEditTarget(undefined)}>{lang('取消', 'Cancel')}</button>
        <button disabled={disconnecting} onClick={async () => {
          setDisconnecting(true);
          const detached = await workspace.disconnect(editTarget.hostId, editTarget.connectionId);
          setDisconnecting(false); setEditTarget(undefined);
          if (detached && !editTarget.disconnectOnly) onManage({ hostId: editTarget.hostId, edit: true });
        }}>{editTarget.disconnectOnly ? lang('断开主机', 'Disconnect host') : lang('断开并编辑', 'Disconnect and edit')}</button>
      </div>
    </dialog>, document.body)}
    <section className="ssh-workspace" id="ssh-workspace" aria-label={lang('SSH 工作区', 'SSH workspace')}>
      {!connected && host && <div className="ssh-notice" role="status">
        <span>{workspace.lost && (workspace.retry || connecting)
          ? lang('连接已中断。当前记录只读，正在自动重连…', 'Connection lost. History is read-only. Reconnecting…')
          : workspace.lost ? lang('连接已中断。当前记录只读，重连后会重新核对主机状态。', 'Connection lost. History is read-only until the host state is checked on reconnect.')
          : connecting ? lang('正在连接', 'Connecting') : lang('已断开连接', 'Disconnected')}</span>
        {(workspace.retry || connecting) ? <button onClick={() => void workspace.disconnect()}>
          {workspace.lost ? lang('取消重连', 'Cancel reconnect') : lang('取消连接', 'Cancel connection')}</button> :
          <button onClick={() => void workspace.connect()}>{needsHostStart(workspace.devices.get(host.id))
            ? lang('启动并连接', 'Start and connect') : lang('重新连接', 'Reconnect host')}</button>}
      </div>}
      {pending && <div className="ssh-notice" role="status"><span>{turnPending}</span>
        {workspace.acknowledgementAvailable && <button type="button" onClick={workspace.acknowledge}>
          {lang('确认知悉，不重发', 'Acknowledge without replay')}
        </button>}
      </div>}
      {issue && <div className="ssh-notice ssh-issue" role="alert"><AlertCircle size={16}/><span>{issue}</span>
      </div>}
      <div className="ssh-body">
        {host && project && route.sessionId ? <SshConversation key={workspace.scope} workbench={workbench} active={active} openImage={openImage}
          language={language} interfaceSettings={interfaceSettings} newSession={newSession}/> : <div className="ssh-empty">
          {project ? <RemoteFolderIcon size={28} expanded/> : <Globe size={28}/>}<h2>{!connected ? lang('SSH 主机', 'SSH hosts') : !project ? lang('远端项目', 'Remote projects') : lang('远端会话', 'Remote sessions')}</h2>
          {!connected ? <button type="button" onClick={onBack}>
            <ArrowLeft size={15}/>{lang('返回本机工作区', 'Return to local workspace')}
          </button> : project ? <button type="button" disabled={opening} onClick={() => void workspace.open()}>
            <Plus size={16}/>{lang('新建会话', 'New session')}
          </button> : <p className="muted">{projects.length ? lang('选择一个远端项目文件夹', 'Choose a remote project folder') :
            lang('主机尚未返回已登记的项目', 'No registered projects returned by the host')}</p>}
        </div>}
      </div>
      <div ref={workbench.bottomHost} className="terminal-bottom-slot"/>
    </section>
  </SessionReferenceTitles.Provider></CommandContextUsage.Provider></CommandCatalog.Provider></FileOpeningContext.Provider>;
}
