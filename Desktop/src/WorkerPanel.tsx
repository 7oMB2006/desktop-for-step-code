import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './worker-entrance.css';
import './permission-approval.css';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Copy, Cpu, FileSearch, Folder, Folders, GitBranch, History, KeyRound, Layers, Link2, MessageSquare, Monitor, Plus, RefreshCw, ShieldAlert, ShieldCheck, SlidersHorizontal, Undo2, Unlink, Unplug } from 'lucide-react';
import './capability-settings.css';
import { WorkerInspector, WorkerTip } from './WorkerSidebar';
import { WorkerLibrary, WorkerGrants, WorkerModelAccess, ProjectScopeTabs, type ProjectScopeMode, Switch, templateSelection } from './WorkerManagement';
import { WorkerAppearanceEditor, WorkerMark } from './WorkerIdentity';
import type { DesktopBridge } from './contracts';
import { DisclosureSelect } from './DisclosureSelect';
import { DisclosureChevron } from './DisclosureChevron';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import { workerBuiltins, workerPresets, type WorkerBuiltin, type WorkerAction, type WorkerIndex, type WorkerInventory, type WorkerManagementState, type WorkerPreset, type WorkerScope } from './worker-management';

type Pair = Extract<WorkerAction, { type: 'pair' }>;
import { repairDescriptions, workerPermissionNames, workerProjectLimit, workerCreationLimit, type WorkerPolicy } from './worker-management';
import { PermissionPicker } from './PermissionPicker';
type PairMode = 'read' | 'collaborate' | 'delegate' | 'custom';
import { workerGuide, workerLaunch, workerPrompt, type WorkerProtocol } from './worker-onboarding';

function ConnectionDetails({ open, label, children }: { open: boolean; label: string; children: React.ReactNode }) {
  const disclosure = useAnimatedDisclosure(open);
  return <details ref={disclosure.details}><summary hidden>{label}</summary>
    <div ref={disclosure.body} inert={!open}><div className="worker-client-body">{children}</div></div>
  </details>;
}

function ActivityPreview({ enabled, zh }: { enabled: boolean; zh: boolean }) {
  return <div className="worker-activity-preview" aria-hidden="true" data-enabled={enabled}>
    <div><MessageSquare size={13}/>{zh ? '独立会话' : 'Independent chats'}</div>
    <div><i className="worker-group-mark"/>{zh ? '外部 Agent' : 'External agents'}
      <span className="worker-counts"><span><i/>{zh ? '1 运行中' : '1 running'}</span>
        <span className="worker-count-pending"><i/>{zh ? '1 待处理' : '1 pending'}</span></span>
    </div>
    <div className="worker-preview-fold"><div>
      <div><WorkerMark preset="Codex"/>{zh ? '修复测试用例' : 'Fix failing tests'}</div>
      <div><WorkerMark preset="Claude Code"/><span className="worker-live">{zh ? '检查构建日志' : 'Review build logs'}</span></div>
    </div></div>
    <div><Folder size={13}/>Desktop For Step Code</div>
  </div>;
}

function LaunchDetails({ label, tip, children, initiallyOpen = false }: { label: string; tip?: string; children: React.ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const disclosure = useAnimatedDisclosure(open);
  return <div className="worker-setting-group">
    <div className="worker-setting-title">
      <button className="permission-approval-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        <DisclosureChevron/>{label}</button>
      {tip && <WorkerTip label={tip} text={tip}/>}
    </div>
    <details ref={disclosure.details}><summary hidden>{label}</summary>
      <div ref={disclosure.body} inert={!open}><div className="worker-launch">{children}</div></div>
    </details>
  </div>;
}

type LedgerProps = { bridge: DesktopBridge; binding: string; zh: boolean; index?: WorkerIndex };

function RetentionTrust({ zh, pinned, locked, save }: {
  zh: boolean; pinned?: string; locked: boolean; save(key: string): void;
}) {
  const [key, setKey] = useState('');
  const [confirmed, confirm] = useState(false);
  return <LaunchDetails label={zh ? '长期保留审批' : 'Retention approval'}
    tip={zh ? '默认由你在本机审批。添加公钥后，仅此连接可使用独立审批器确认长期保留请求。'
      : 'Approval is local by default. A public key allows an independent approver to confirm retention for this connection only.'}>
    <p className="worker-status">{zh ? '审批必须由人确认，派工 Agent 不能持有签名权限。'
      : 'Approval requires a person. The dispatching agent must not have signing access.'}</p>
    {pinned ? <>
      <code>{pinned}</code>
      <button disabled={locked} onClick={() => save('')}><Unlink size={14}/>{zh ? '恢复本机审批' : 'Return to local approval'}</button>
    </> : <>
      <label>{zh ? '审批公钥' : 'Approval public key'}
        <input autoComplete="off" spellCheck={false} placeholder="Ed25519 · Base64url" value={key}
          disabled={locked} onChange={e => { setKey(e.target.value.trim()); confirm(false); }}/></label>
      <label className="checkbox"><input type="checkbox" checked={confirmed} disabled={locked}
        onChange={e => confirm(e.target.checked)}/>{zh ? '已独立核对公钥及人审要求' : 'Verified key and human review independently'}</label>
      <button disabled={locked || !confirmed || !/^[a-zA-Z0-9_-]{43}$/u.test(key)}
        onClick={() => save(key)}><KeyRound size={14}/>{zh ? '信任本次连接' : 'Trust for this connection'}</button>
    </>}
  </LaunchDetails>;
}

function Inventory(props: LedgerProps) {
  const [open, setOpen] = useState(false);
  const disclosure = useAnimatedDisclosure(open);
  return <>
    <button className="permission-approval-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
      <DisclosureChevron/>{props.zh ? '当前账号的派工账本' : 'Dispatch ledger for this account'}</button>
    <details ref={disclosure.details}><summary hidden>{props.zh ? '派工账本' : 'Dispatch ledger'}</summary>
      <div ref={disclosure.body} inert={!open}>{open && <WorkerLedger {...props}/>}</div>
    </details>
  </>;
}

export function WorkerLedger({ bridge, binding, zh, index }: LedgerProps) {
  const [page, setPage] = useState<WorkerInventory>();
  const [caller, setCaller] = useState('');
  const [trash, setTrash] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const restore = async (taskId: string, attemptId: string) => {
    setRestoring(true);
    try {
      await bridge.workerAction({ type: 'protect-reply', taskId, attemptId });
      setCursors([]);
    } catch { setError(true); }
    finally { setRestoring(false); }
  };
  const [cursors, setCursors] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [inspection, inspect] = useState<{ anchor: string; attempt: string }>();
  const selected = inspection && index?.rows.find(row => row.attemptId === inspection.anchor);
  useEffect(() => {
    let stale = false;
    setError(false);
    void bridge.workerInventory(binding, cursors.at(-1), { ...(caller && { caller }), trash }).then(value => {
      if (!stale) setPage(value);
    }, () => { if (!stale) { setPage(undefined); setError(true); } });
    return () => { stale = true; };
  }, [binding, bridge, cursors, index, caller, trash]);
  const reasons = { unknown: '状态未确认', active: '使用中', recycled: '回答已回收', retained: '长期保留',
    private: '本机接管记录', review: '待核对', protected: '受保护' };
  const bytes = (value: number) => value < 1024 ? `${value} B` : value < 1048576
    ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1048576).toFixed(1)} MiB`;
  const nav = (label: string, icon: React.ReactNode, disabled: boolean, go: () => void) =>
    <button className="icon-button" aria-label={label} data-tooltip={label} disabled={disabled} onClick={go}>{icon}</button>;
  return <div className="worker-launch worker-ledger">
        <div className="worker-ledger-filters">
          <DisclosureSelect aria-label={zh ? '派工方' : 'Caller'} value={caller}
            onChange={e => { setCaller(e.target.value); setCursors([]); inspect(undefined); }}>
            <option value="">{zh ? '全部派工方' : 'All callers'}</option>
            {page?.callers?.map(c => <option key={c.id} value={c.id}>
              {c.name ?? (zh ? '已断开' : 'Offline')} · {c.id.slice(0, 8)} · {zh ? `${c.tasks} 个任务` : `${c.tasks} tasks`} · {bytes(c.bytes)}
            </option>)}
          </DisclosureSelect>
          <div className="workbench-segmented">
            {[false, true].map(bin => <button type="button" key={String(bin)} aria-pressed={trash === bin}
              onClick={() => { setTrash(bin); setCursors([]); inspect(undefined); }}>
              {bin ? `${zh ? '回收站' : 'Trash'} · ${page?.trashed ?? 0}` : zh ? '全部' : 'All'}
            </button>)}
          </div>
        </div>
        <div className="external-connector-row-heading">
          <strong role="status">{error ? (zh ? '账本不可用' : 'Ledger unavailable') : !page ? (zh ? '读取中' : 'Loading')
            : zh ? `${page.tasks} 个任务 · ${page.attempts} 轮 · 账本占用 ${bytes(page.bytes)}`
              : `${page.tasks} tasks · ${page.attempts} turns · Ledger ${bytes(page.bytes)}`}</strong>
          {nav(zh ? '刷新账本' : 'Refresh ledger', <RefreshCw size={15}/>, !page && !error, () => setCursors([]))}
          {nav(zh ? '上一页' : 'Previous page', <ChevronLeft size={15}/>, !cursors.length, () => setCursors(cursors.slice(0, -1)))}
          {nav(zh ? '下一页' : 'Next page', <ChevronRight size={15}/>, !page?.next, () => page?.next && setCursors([...cursors, page.next]))}
        </div>
        {page && <p className="worker-status">{zh ? `授权已失效或离线 ${page.disconnected} 轮 · 不含工作目录`
          : `${page.disconnected} offline or no longer authorized · Excludes working directories`}</p>}
        {page && <dl className="worker-storage-usage">
          <dt>{zh ? '公开回答' : 'Public replies'}</dt><dd>{bytes(page.replies)}</dd>
          <dt>{zh ? '私聊、交接与修复材料' : 'Private turns, handoffs and edits'}</dt><dd>{bytes(page.privateBytes)}</dd>
          <dt>{zh ? '派工、事件与轮次记录' : 'Requests, events and receipts'}</dt><dd>{bytes(page.bytes - page.privateBytes - page.replies)}</dd>
        </dl>}
        {page && <p className="worker-status">{zh ? `计划回收的会话内容 ${bytes(page.scheduledBytes ?? 0)} · 保留任务回执和工程文件`
          : `${bytes(page.scheduledBytes ?? 0)} of history scheduled for removal · Receipts and files are kept`}</p>}
        {trash && page && !page.rows.length && <p>{zh ? '回收站为空' : 'Trash is empty'}</p>}
        {page?.rows.map(row => <div className="worker-ledger-row" key={row.attemptId}>
          <span>{row.name ?? (zh ? '不可用连接' : 'Unavailable connection')} · {row.caller.slice(0, 8)}
            {' · '}{zh ? ({ direct: '外部目录', isolated: '隔离工作树', scratch: '临时空间' })[row.mode] : row.mode}
            {' · '}{bytes(row.bytes)}</span>
          <span>{new Date(row.lastUsed).toLocaleString()} · {row.taskId.slice(0, 8)} / {row.attemptId.slice(0, 8)}
            {' · '}{row.purged ? (zh ? '会话已清除' : 'History removed')
              : row.cleanup && row.connected ? (row.cleanup.purgeAt ? (zh ? '最早清除' : 'Remove after') : (zh ? '移入回收站' : 'Move to trash')) +
                ` ${new Date(row.cleanup.purgeAt ?? row.cleanup.trashAt).toLocaleString()}`
              : row.request === 'recycle' ? (zh ? '回收待审批' : 'Removal pending approval')
              : row.request === 'retain' ? (zh ? '保留待审批' : 'Retention pending approval')
              : zh ? reasons[row.reason] : row.reason}
            {row.recycleAfter && ` · ${zh ? '最早回收回答' : 'Earliest reply removal'} ${new Date(row.recycleAfter).toLocaleString()}`}</span>
          {row.connected && <div className="worker-ledger-actions">
          {trash && row.cleanup?.purgeAt && <button type="button" disabled={restoring}
            onClick={() => void restore(row.taskId, row.attemptId)}>
            <Undo2 size={14}/>{zh ? '恢复并保留' : 'Restore and keep'}</button>}
          {index?.rows.some(r => r.taskId === row.taskId)
            && nav(`${zh ? '查看任务' : 'Inspect task'} ${row.taskId.slice(0, 8)}${row.latest ? '' : ` / ${row.attemptId.slice(0, 8)}`}`,
              <FileSearch size={15}/>, false, () => {
                const anchor = index.rows.find(r => r.taskId === row.taskId);
                if (anchor) inspect({ anchor: anchor.attemptId, attempt: row.attemptId });
              })}
          </div>}
        </div>)}
        {selected && <WorkerInspector binding={binding} bridge={bridge} row={selected} initialAttempt={inspection?.attempt} language={zh ? 'zh' : 'en'}
          close={() => inspect(undefined)}/>}
  </div>;
}

export function WorkerPanel({ bridge, language, index, onStorage, onModels, settingsOpen, initialReview }: { bridge: DesktopBridge; language: string; index?: WorkerIndex; onStorage?: () => void; onModels?: () => void; settingsOpen?: boolean; initialReview?: 'access' | 'profiles' }) {
  const [reviewKind, filterReview] = useState(initialReview);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [state, setState] = useState<WorkerManagementState>();
  const joint = useRef<HTMLSpanElement>(null);
  const launch = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const from = launch.current;
    launch.current = null;
    if (!from || !state?.enabled || !heading.current) return;
    heading.current.focus({ preventScroll: true });
    const surface = heading.current.closest('.workbench-surface');
    const mark = surface?.querySelector<HTMLElement>('.worker-hub-heading .worker-joint');
    if (!mark || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const to = mark.getBoundingClientRect();
    if (!to.width) return;
    const x = from.left - to.left + (from.width - to.width) / 2;
    const y = from.top - to.top + (from.height - to.height) / 2;
    const start = `translate(${x}px, ${y}px) scale(${from.width / to.width})`;
    const flight = mark.animate([{ transform: start }, { transform: start, offset: .36, easing: 'cubic-bezier(.4,0,.16,1)' },
      { transform: 'none' }], { duration: 740 });
    const picker = surface?.querySelector('.worker-pick');
    const reveal = picker?.animate([{ opacity: 0, transform: 'translateY(8px)' },
      { opacity: 1, transform: 'none' }], { delay: 440, duration: 280, fill: 'backwards', easing: 'ease-out' });
    const finish = () => { flight.finish(); reveal?.finish(); };
    picker?.addEventListener('focusin', finish);
    return () => {
      picker?.removeEventListener('focusin', finish);
      flight.cancel(); reveal?.cancel();
    };
  }, [state]);
  const [step, go] = useState<'home' | 'agents' | 'mode' | 'projects'>('home');
  const [mode, setMode] = useState<PairMode>('read');
  const [policy, setPolicy] = useState<WorkerPolicy>({ preset: 'ask', reviewer: 'caller' });
  const policyLabel = (p: WorkerPolicy, caller: string) => workerPermissionNames[p.preset][language === 'zh' ? 0 : 1]
    + (p.preset === 'full-access' ? '' : ' · ' + (p.reviewer === 'caller' ? t(`${caller} 审批`, `Reviewed by ${caller}`) : t('本机审批', 'Local review')));
  const policyDetail = (p: WorkerPolicy) => p.preset === 'full-access'
    ? t('隔离工作树内的修复无需确认。不会自动合并，也不开放任意命令。', 'Isolated repairs run without confirmation. No automatic merge or arbitrary commands.')
    : p.preset === 'ask' ? t('每次隔离修复都需批准。', 'Every isolated repair requires approval.')
    : t('源码和测试目录内的常规小改动自动写入，其他修复需批准。', 'Routine small source and test edits apply automatically. Other repairs require approval.');
  const [expanded, expand] = useState<string>();
  const [preset, setPreset] = useState<WorkerPreset>('custom');
  const [name, setName] = useState('');
  const [model, setModel] = useState('step-5');
  const [routes, setRoutes] = useState<string[]>([]);
  const [poolDefault, setPoolDefault] = useState<string>();
  const [builtins, setBuiltins] = useState<WorkerBuiltin[]>(['default']);
  const [custom, setCustom] = useState<string[]>([]);
  const [library, setLibrary] = useState(false);
  const builtinNames = { default: t('通用', 'Default'), explorer: t('探索', 'Explorer'),
    reviewer: t('审查', 'Reviewer'), validator: t('验证', 'Validator') };
  const templates = (ids: readonly WorkerBuiltin[] = workerBuiltins) =>
    `${t('内置模板', 'Built-in workers')} · ${ids.join(', ') || t('无', 'None')} · ACP: ${ids[0] ?? selectedTemplates[0]?.name ?? '-'}`;
  const [projects, setProjects] = useState<Pair['projects']>([]);
  const [scopeMode, setScopeMode] = useState<ProjectScopeMode>('manual');
  const [bulkAliases, setBulkAliases] = useState<Record<string, string>>({});
  const [bulkAccess, setBulkAccess] = useState<NonNullable<Pair['trustedAccess']>>('read');
  const [createProjects, setCreateProjects] = useState(false);
  const [background, setBackground] = useState(false);
  const [scratch, setScratch] = useState(false);
  const [retention, setRetention] = useState('7');
  const [customDays, setCustomDays] = useState('30');
  const [callerCleanup, setCallerCleanup] = useState(false);
  const [recordConversation, setRecordConversation] = useState(true);
  const [requestLimit, setRequestLimit] = useState('');
  const [dailyLimit, setDailyLimit] = useState('');
  const [onDemand, setOnDemand] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const options = useAnimatedDisclosure(advanced);
  const [showAliases, setShowAliases] = useState(false);
  const aliases = useAnimatedDisclosure(showAliases);
  const [scopes, setScopes] = useState<Record<string, WorkerScope>>({});
  const modeNames = { read: t('只读', 'Read only'), isolated: t('隔离开发', 'Isolated development'), direct: t('原目录开发', 'In-place development') };
  const modeDetails = {
    read: t('此申请仅允许读取，长期有效也不能修改文件或创建工作树。开发需另行申请。', 'Read only, even with persistent access. Edits and worktree creation require a separate request.'),
    isolated: t('从主仓库创建独立工作树和分支，写入 Git 注册信息。只在新工作树内修复，每批补丁由你确认。', 'Creates a branch and worktree in the main Git repository. Only the new checkout can be patched, with your approval for each batch.'),
    direct: t('补丁会直接修改此目录中的原文件，不创建副本。每批补丁都由你在本机确认。', 'Patches modify original files in this folder without a copy. You must approve each batch locally.'),
  };
  const durationDetails = {
    task: t('首轮派工即消耗，不可续派。', 'Consumed by the first admitted turn. No follow-ups.'),
    session: t('只可续派首个任务，不可另开任务。', 'Follow-ups to the first task only.'),
    persistent: t('此连接可多次派工，直至撤销或授权失效。', 'Repeated dispatch until revoked or invalidated.'),
  };
  const scopeNames = { task: t('仅一轮', 'One turn'), session: t('仅一个会话', 'One session'),
    persistent: t('长期有效', 'Persistent'), pending: t('目录待审批', 'Directory pending'),
    rejected: t('已拒绝', 'Rejected'), revoked: t('已撤销', 'Revoked') };
  const [protocols, setProtocols] = useState<Record<string, WorkerProtocol>>({});
  const [singleServer, setSingleServer] = useState<Record<string, boolean>>({});
  const [confirmation, setConfirmation] = useState<WorkerAction>();
  const [connection, setConnection] = useState<Extract<WorkerAction, { type: 'test' | 'rotate' | 'revoke' }>>();
  const [failedCheck, setFailedCheck] = useState(-1);
  const connectionDialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = connectionDialog.current;
    if (!connection || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [connection]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) (stepHeading.current ?? heading.current)?.focus();
    previousStep.current = step;
  }, [step]);
  const resetDraft = (agent: WorkerPreset = 'custom', label = '', access: PairMode = 'read', preserveStorage = false) => {
    setPolicy({ preset: access === 'delegate' ? 'full-access' : access === 'collaborate' ? 'approve-for-me' : 'ask',
      reviewer: access === 'custom' ? 'local' : 'caller' });
    const delegate = access === 'delegate';
    setAdvanced(false); setShowAliases(false); setModel('step-5'); setDailyLimit(''); setRequestLimit('');
    setBuiltins(delegate ? [...workerBuiltins] : ['default']);
    setCustom([]); setPoolDefault(undefined);
    setRoutes([]);
    setProjects([]); setCreateProjects(delegate); setName(label);
    setScopeMode(delegate ? 'trusted' : 'manual'); setBulkAliases({});
    setBulkAccess(delegate || access === 'collaborate' ? 'repair' : 'read');
    setBackground(delegate); setScratch(delegate); setOnDemand(delegate);
    if (!preserveStorage) {
      setRetention('7'); setCustomDays('30'); setCallerCleanup(false); setRecordConversation(true);
    }
    setPreset(agent); setMode(access);
  };
  const trigger = useRef<HTMLElement | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const disclosure = useAnimatedDisclosure(!!confirmation);
  const ask = (action: WorkerAction, target: HTMLElement) => {
    trigger.current = target;
    setError(''); setNotice(''); setConfirmation(action);
  };
  const close = () => {
    setConfirmation(undefined);
    setConnection(undefined);
    requestAnimationFrame(() => {
      const target = trigger.current;
      (target?.isConnected && !target.matches(':disabled') ? target : heading.current)?.focus();
    });
  };
  const act = async (action?: WorkerAction) => {
    const ticket = ++generation.current;
    setFailedCheck(-1);
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await (action ? bridge.workerAction(action) : bridge.workerState());
      if (ticket !== generation.current) return;
      if (action?.type === 'enable' && next.enabled) launch.current = joint.current?.getBoundingClientRect() ?? null;
      setState(next);
      if (action?.type === 'pair' || action?.type === 'disable') {
        resetDraft(); go('home');
        const added = next.clients.find(c => !state?.clients.some(old => old.id === c.id));
        expand(action.type === 'pair' ? added?.id : undefined);
        if (action.type === 'pair') setNotice(t('已授权。请将启动配置添加到派工方。', 'Authorized. Add the launch configuration to your agent.'));
      }
      if (action?.type === 'rotate' || action?.type === 'revoke') {
        const rotated = action.type === 'rotate';
        expand(rotated ? action.id : undefined);
        setNotice(rotated ? t('凭据已轮换。请从「启动配置」复制新配置，更新派工方并重新连接。',
          'Credentials rotated. Copy the new launch configuration, update the caller and reconnect.')
          : t('连接已撤销，历史记录和项目文件已保留。', 'Connection revoked. History and project files were kept.'));
        close();
      }
      return true;
    } catch (reason) {
      if (ticket !== generation.current) return;
      const stale = reason instanceof Error && /worker:(stale|revoked|scope)/u.test(reason.message);
      const code = reason instanceof Error ? reason.message : '';
      const issue = /worker:project-(changed|removed)-(\d+)/u.exec(code);
      const project = issue && action?.type === 'session-grant' && state?.clients.find(c => c.id === action.id)
        ?.projects.find(p => p.id === action.existing?.projects[Number(issue[2])])?.path;
      const failed = action?.type === 'test' ? ['file', 'credentials', 'discover'].findIndex(stage => code.includes(`worker:test-${stage}`)) : -1;
      setFailedCheck(failed);
      setError(failed === 0 ? t('无法读取连接文件，请检查文件是否仍在原位置。', 'Cannot read the connection file. Check its location.')
        : failed === 1 ? t('无法解密连接凭据，请核对本机登录账户。', 'Cannot unlock the credentials. Check the local login.')
        : failed === 2 ? t('本机授权查询失败，请检查百工服务后重试。', 'The local access query failed. Check the worker service and retry.')
        : code.includes('worker:isolation-unavailable') ? t('隔离开发需要主仓库根目录，不能从关联工作树再次创建。请让派工方重新申请主仓库。',
          'Isolation requires the main repository root. Ask the caller to request that root instead of a linked worktree.')
        : code.includes('worker:directory-baseline') ? t('无法核验目录基线。若是关联工作树，请检查主仓库授权、工作树注册和本地分支。',
          'Cannot verify the folder baseline. For linked worktrees, check main repository access, registration and the local branch.')
        : project && issue?.[1] === 'removed' ? t(`项目已不在工作区：${project}。请先在「项目权限」中移除该项目。`,
          `Project no longer in the workspace: ${project}. Remove it under Project access first.`)
        : project ? t(`目录不可用或已被替换：${project}。请取消勾选后重试，或在「项目权限」中移除后重新添加。`,
          `Directory unavailable or replaced: ${project}. Deselect it and retry, or remove and re-add it under Project access.`)
        : stale ? t('账号或项目授权发生变化，请刷新后重新核对。', 'Account or project access changed. Refresh and review.')
        : t('操作未确认，请刷新状态。', 'Operation unconfirmed. Refresh the status.'));
    } finally {
      if (ticket === generation.current) { setBusy(false); if (confirmation) close(); }
    }
  };
  useEffect(() => {
    if (!settingsOpen) void act();
    return () => { generation.current++; };
  }, [bridge, settingsOpen]);
  useEffect(() => {
    if (confirmation?.type === 'pair') review.current?.focus();
    else if (confirmation) cancel.current?.focus();
  }, [confirmation]);
  const review = useRef<HTMLDivElement>(null);
  const locked = busy || !!confirmation || !!connection;
  const openConnection = (type: 'test' | 'rotate' | 'revoke', id: string, el: HTMLElement) => {
    trigger.current = el;
    setError(''); setNotice('');
    const action = { type, id };
    setConnection(action);
    if (type === 'test') void act(action);
  };
  const client = connection && state?.clients.find(c => c.id === connection.id);
  const testing = connection?.type === 'test';
  const rotating = connection?.type === 'rotate';
  const affected = connection && index?.rows.filter(r => r.connectionId === connection.id &&
    (r.phase === 'running' || r.phase === 'unconfirmed' || r.stopping));
  const trusted = scopeMode === 'trusted';
  const manual = scopeMode === 'manual';
  const selected = manual ? projects.filter(p => state?.projects.includes(p.path))
    : (state?.projects ?? []).map((path, i) => ({ path, alias: bulkAliases[path] ?? `project-${i + 1}`,
      isolated: bulkAccess !== 'read', repairs: bulkAccess === 'repair' }));
  const repairs = createProjects || selected.some(p => p.repairs) || trusted && bulkAccess === 'repair';
  const projectDraft = (path: string, i: number) => selected.find(p => p.path === path) ?? { path, alias: `project-${i + 1}`,
    ...((mode === 'collaborate' || mode === 'delegate') && { isolated: true, repairs: true }) };
  const aliasesValid = selected.length <= workerProjectLimit && new Set(selected.map(p => p.alias.toLowerCase())).size === selected.length
    && selected.every(p => /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(p.alias));
  const hasScope = trusted || createProjects || scratch || onDemand || selected.length > 0;
  const limitValid = [requestLimit, dailyLimit].every(v => !v || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1000000));
  const days = Number(retention === 'custom' ? customDays : retention);
  const daysValid = retention === 'keep' || retention === 'replies' || (Number.isInteger(days) && days >= 1 && days <= 365);
  const expireReplies = retention === 'replies';
  const cleanup = retention !== 'keep' && !expireReplies && daysValid ? { days, caller: callerCleanup } : undefined;
  const routeLabel = (id: string) => {
    const item = state?.routes?.find(r => r.id === id);
    return item ? [item.provider, item.model, item.efforts.join(' / ')].filter(Boolean).join(' · ') : t('资源已失效', 'Unavailable');
  };
  const selectedTemplates = state?.templates?.filter(item => custom.includes(item.id)) ?? [];
  const valid = builtins.length + selectedTemplates.length > 0 && hasScope && aliasesValid && limitValid && daysValid
    && routes.every(id => state?.routes?.some(r => r.id === id));
  const summary = [[...builtins.map(id => builtinNames[id]), ...selectedTemplates.map(item => item.name)].join(' / '),
    dailyLimit && t(`24 小时 ${dailyLimit} 次`, `${dailyLimit} per 24h`),
    requestLimit ? t(`上限 ${requestLimit} 次请求`, `${requestLimit} requests`) : t('常规配额', 'Standard quotas'),
    background ? t('可后台启动', 'Background launch') : t('仅运行时', 'While open'),
    scratch && t('临时空间', 'Scratch'), onDemand && t('可申请目录访问', 'Directory requests'),
    recordConversation ? t('保留协作会话', 'Keep collaboration history') : t('不记录协作时间线', 'Timeline off'),
    cleanup && t(`验收 ${days} 天后移入回收站`, `Trash ${days} days after acceptance`),
    retention === 'keep' && t('长期保留', 'Keep indefinitely'),
    expireReplies && t('验收 7 天后清除公开回答', 'Remove accepted replies after 7 days')].filter(Boolean).join(' · ');
  const allowPair = !locked && state?.enabled && state.available && !!state.binding && state.clients.length < 16;
  const home = step === 'home' && !library;
  const management = { zh: language === 'zh', locked, error, act, clear: () => { setError(''); setNotice(''); } };
  const modes = [
    { id: 'read', Icon: FileSearch, title: t('只读探索', 'Read only'), detail: t('查代码、做审查。不能修改项目文件。', 'Explore and review code without editing project files.') },
    { id: 'collaborate', Icon: GitBranch, title: t('协作开发', 'Collaborate'), detail: t(`常规修复自动执行，其余交给 ${name} 审批。`, `Routine repairs run automatically. ${name} reviews the rest.`) },
    { id: 'delegate', Icon: ShieldCheck, title: t('全权委派', 'Delegate fully'), detail: t(`信任 ${name} 访问当前和未来的 DFSC 项目、创建项目和后台启动。隔离修复免逐项确认。未加入 DFSC 的关联工作树不继承项目权限。`, `Trust ${name} with current and future DFSC projects, project creation and background launch. Isolated repairs need no individual approvals. Unregistered Git worktrees do not inherit project access.`) },
    { id: 'custom', Icon: SlidersHorizontal, title: t('自定义权限', 'Custom access'), detail: t('分别为各项目设置只读、隔离接手或修复权限。', 'Set read, takeover or repair access per project.') },
  ] as const;
  const agentPicker = <div className="worker-agents">{workerPresets.map(p =>
    <button type="button" key={p} disabled={!allowPair} onClick={() => {
      resetDraft(p, p === 'custom' ? '' : p); setNotice(''); go('mode');
    }}><WorkerMark preset={p}/>{p === 'custom' ? t('自定义', 'Custom') : p}</button>)}</div>;
  const target = confirmation && 'id' in confirmation ? state?.clients.find(c => c.id === confirmation.id) : undefined;
  const directory = confirmation && 'request' in confirmation ? target?.requests.find(r => r.id === confirmation.request) : undefined;
  const channel = state?.channel === 'fixture' ? t('模拟模型', 'Simulated model')
    : state?.channel === 'api' ? 'Step API' : state?.channel === 'plan' ? 'Step Plan' : t('未登录', 'Not signed in');
  const button = (label: string, icon: React.ReactNode, onClick: (target: HTMLButtonElement) => void, disabled = locked) =>
    <button type="button" className="icon-button" aria-label={label} data-tooltip={label} disabled={disabled}
      onClick={event => onClick(event.currentTarget)}>{icon}</button>;
  if (home && state?.firstUse && state.available && !state.enabled && !state.expiryFailure && !state.otherBindings) {
    return <section className="worker-panel worker-welcome" aria-label={t('百工接入', 'Worker access')} aria-busy={busy}>
      <span ref={joint} className="worker-joint" aria-hidden="true"/>
      <h2>{t('天工 · 百工', 'Workers')}</h2>
      <p>{t('让其他 Agent，充分发挥 Step 的能力。', 'Let other agents put Step to work.')}</p>
      <button type="button" className="primary" disabled={locked} onClick={() => void act({ type: 'enable' })}>
        {t('开启百工', 'Enable Workers')}<ArrowRight size={16}/>
      </button>
      <small>{t('开启本机派工后，只有你授权的 Agent 才能提交任务。', 'Only agents you authorize can submit tasks on this device.')}</small>
      {error && <div className="remote-stage-error" role="alert">{error}
        <button disabled={locked} onClick={() => void act()}>{t('刷新状态', 'Refresh status')}</button>
      </div>}
    </section>;
  }
  return <section className="external-connectors worker-panel" aria-label={t('百工接入', 'Worker access')} aria-busy={busy}>
    {reviewKind && <div className="remote-section-heading"><h3>{reviewKind === 'access' ? t('目录待审批', 'Directory requests') : t('模板待审批', 'Profile requests')}</h3>
      <button onClick={() => filterReview(undefined)}>{t('全部连接', 'All connections')}</button></div>}
    {!reviewKind && step === 'home' && state?.enabled && <div className="workbench-segmented worker-management-tabs">
      <button aria-pressed={!library} onClick={() => { management.clear(); setLibrary(false); }}><Link2 size={14}/>{t('外部 Agent', 'External agents')}</button>
      <button aria-pressed={library} onClick={() => { management.clear(); setLibrary(true); }}><Layers size={14}/>{t('Worker 管理', 'Manage workers')}
        {state.clients.some(c => c.proposals.some(p => p.state === 'pending')) && <i aria-label={t('有待审核提案', 'Pending proposals')}/>}</button>
    </div>}
    {library && state && <WorkerLibrary key={state.binding} {...management} state={state}/>}
    {home && !reviewKind && <div className="remote-section-heading worker-heading">
      <h2 ref={heading} tabIndex={-1}>{t('本机服务', 'Local service')}</h2>
      <span className="external-connector-status">{!state ? t('读取中', 'Loading') : !state.available
        ? t('运行环境不可用', 'Runtime unavailable') : channel}</span>
      {button(t('刷新百工状态', 'Refresh workers'), <RefreshCw size={15}/>, () => void act())}
      <label className="worker-switch">{t('允许本机派工', 'Allow local dispatch')}
        <button type="button" role="switch" aria-checked={!!state?.enabled} className={`cap-switch${state?.enabled ? ' on' : ''}`}
          disabled={locked || !state || !state.enabled && !state.available}
          onClick={event => state?.enabled ? ask({ type: 'disable' }, event.currentTarget) : void act({ type: 'enable' })}><span/></button>
      </label>
    </div>}
    {error && !connection && <p className="remote-stage-error" role="alert">{error}
      {reviewKind && <button disabled={locked} onClick={() => void act()}>{t('刷新状态', 'Refresh status')}</button>}</p>}
    {state?.expiryFailure && <p className="remote-stage-error" role="alert">
      {t('到期回收未完成，请核对派工账本。', 'Reply expiry did not finish. Check the dispatch ledger.')}</p>}
    {notice && <p className="worker-status" role="status">{notice}</p>}
    {home && state?.otherBindings && <div className="remote-section-heading">
      <span>{t('其他登录或渠道仍占用连接名额', 'Other logins or channels still occupy connection slots')}</span>
      <button type="button" disabled={locked} onClick={e => ask({ type: 'revoke-other-bindings',
        confirmation: state.otherBindings! }, e.currentTarget)}>{t('撤销其他连接', 'Revoke other connections')}</button>
    </div>}
    {state && !state.enabled && <p className="worker-status">{t('本机派工已关闭，外部 Agent 无法提交任务。', 'Local dispatch is off. External agents cannot submit tasks.')}</p>}
    {home && state?.enabled && !state.binding && <p className="worker-status">{t('登录 Step 后即可添加 Agent。', 'Sign in to Step to add an agent.')}</p>}
    {state?.enabled && (step === 'agents' || home && !state.clients.length) && <section className="worker-pick">
      {step === 'agents' && <button className="remote-text-action" onClick={() => go('home')}><ChevronLeft size={14}/>{t('返回连接', 'Connections')}</button>}
      <h3 ref={stepHeading} tabIndex={-1}>{t('谁来派工？', 'Who will dispatch tasks?')}</h3>
      {agentPicker}
    </section>}
    {reviewKind && state && !state.clients.some(c => (reviewKind === 'access' ? c.requests : c.proposals).some(r => r.state === 'pending')) &&
      <p role="status">{t('没有待审批申请。', 'No requests awaiting approval.')}</p>}
    {home && state?.enabled && state.clients.length > 0 && <section className="external-connector-list">
      {!reviewKind && <div className="remote-section-heading"><h3>{t('已授权连接', 'Authorized connections')} · {state.clients.length} / 16</h3>
        <button disabled={!allowPair} onClick={() => { setNotice(''); go('agents'); }}><Plus size={14}/>{t('添加 Agent', 'Add agent')}</button></div>}
      {state.clients.map(c => {
        const protocol = protocols[c.id] ?? 'mcp';
        const format = protocol === 'mcp' && !singleServer[c.id] ? 'servers' : protocol;
        const config = workerLaunch(state, c, format);
        const firstWorker = (c.builtins ?? workerBuiltins)[0] ?? state.templates?.find(item => c.customTemplates?.includes(item.id))?.id
          ?? c.proposals.find(p => p.state === 'approved' && !c.disabledProposals?.includes(p.id))?.id ?? 'authorized-worker-id';
        const pending = [...c.requests, ...c.proposals].filter(r => r.state === 'pending').length;
        if (reviewKind && !(reviewKind === 'access' ? c.requests : c.proposals).some(r => r.state === 'pending')) return null;
        const open = !!reviewKind || expanded === c.id;
        const status = !c.listening ? t('不可用', 'Offline') : c.dispatched ? t('已有派工完成', 'Task completed')
          : c.connected ? t('本机已连通', 'Local link ready') : t('已配置', 'Configured');
        return <article className="external-connector-row" key={c.id}>
          {reviewKind ? <strong>{c.name}</strong> : <button className="worker-client" data-client={c.id} disabled={locked} aria-expanded={open} onClick={() => expand(open ? undefined : c.id)}>
            <WorkerMark preset={c.preset} avatar={c.appearance?.avatar}/><strong>{c.name}
              {state.clients.some(other => other.id !== c.id && other.name === c.name) && ` · ${c.id.slice(0, 8)}`}</strong>
            <span>{t(`${c.projects.length} 个项目`, `${c.projects.length} projects`)}</span>
            <span className={`remote-status ${pending ? 'is-pending' : !c.listening ? 'is-offline' : c.connected ? 'is-online' : ''}`}>
              <i/>{pending ? t(`${pending} 项待审批`, `${pending} pending`) : status}</span>
            <DisclosureChevron/>
          </button>}
          <ConnectionDetails open={open} label={c.name}>
          {!reviewKind && <><div className="external-connector-row-heading"><strong>{t('连接信息', 'Connection')} <small>· {c.id.slice(0, 8)}</small></strong>
            {button(t('测试连接', 'Test connection'), <Unplug size={15}/>, el => openConnection('test', c.id, el))}
            {button(t('轮换凭据', 'Rotate credentials'), <KeyRound size={15}/>, el => openConnection('rotate', c.id, el))}
            {button(t('撤销连接', 'Revoke connection'), <Unlink size={15}/>, el => openConnection('revoke', c.id, el))}
          </div>
          <WorkerGrants key={`${state.binding}:${c.revision}:${c.authorizationRevision}`} {...management} state={state} client={c} manageModels={onModels}/>
          <LaunchDetails label={t('运行与存储详情', 'Runtime and storage details')}>
          <p className="worker-status"><Monitor size={14}/> {c.background ? t('可后台启动', 'Background allowed') : t('仅应用运行时', 'While app is running')}</p>
          <p className="worker-status">{[
            pending > 0 && status,
            c.scratch && t('临时空间', 'Scratch'),
            c.requestLimit && `${t('请求可用', 'Requests available')} ${c.remainingRequests ?? '?'} / ${c.requestLimit}`,
            c.dailyLimit && `${t('24 小时可用', '24h available')} ${c.dailyRemaining ?? '?'} / ${c.dailyLimit}`,
            c.expireReplies && t('已验收回答保留 7 天', 'Accepted replies kept for 7 days'),
            c.cleanup && t(`验收 ${c.cleanup.days} 天后移入回收站`, `Trash after ${c.cleanup.days} days`),
            c.cleanup?.caller && t('派工方可提前回收', 'Caller may trash early'),
            c.recordConversation && t('保存协作时间线', 'Conversation history enabled'),
            c.onDemand && `${t('可申请目录', 'Directory requests')}: ${(c.directoryModes ?? ['read']).map(m => modeNames[m]).join(' / ')}`,
            c.dispatched && (state.channel === 'fixture' ? t('模拟派工完成', 'Simulated task completed') : t('真实派工完成', 'Live task completed')),
          ].filter(Boolean).join(' · ')}</p>
          {(c.createProjects || !!c.projects.length) && <section className="worker-grants">
            <h4>{t('已授权项目', 'Authorized projects')}</h4>
            {c.createProjects && <p className="worker-status">{t('允许在专属目录新建 Git 项目', 'Can create Git projects in a dedicated directory')}</p>}
            {c.projects.map(p => <div key={p.id}>
              <strong>{p.alias}</strong>
              <span>{p.directRepairs ? p.repairs ? t('原项目与隔离修复', 'Original and isolated repairs') : t('原项目修复', 'Original repairs')
                : p.repairs ? t('隔离修复', 'Isolated repairs')
                : p.isolated ? t('只读与隔离接手', 'Read and isolated takeover') : t('只读', 'Read only')}</span>
              <bdi dir="ltr">{p.path}</bdi>
            </div>)}
          </section>}
          </LaunchDetails>
          </>}
          {c.requests.filter(r => !reviewKind || reviewKind === 'access' && r.state === 'pending').map(r => <LaunchDetails key={`${reviewKind}:${r.id}`} initiallyOpen={!!reviewKind} label={`${scopeNames[r.state]} · ${modeNames[r.mode ?? 'read']} · ${r.id.slice(0, 8)}`}>
            <p className="worker-answer"><bdi dir="ltr">{r.cwd}</bdi></p>
            <p className="worker-status">{t('调用方说明', 'Caller note')} · <bdi>{r.reason}</bdi></p>
            {r.state === 'pending' ? <>
              <p className="worker-status">{modeDetails[r.mode ?? 'read']}</p>
              {r.check && <label>{t('授权期限', 'Access duration')}
                <DisclosureSelect value={scopes[r.id] ?? 'task'} disabled={locked} onChange={e =>
                  setScopes({ ...scopes, [r.id]: e.target.value as WorkerScope })}>
                  {(['task', 'session', 'persistent'] as const).map(s => <option key={s} value={s}>{scopeNames[s]}</option>)}
                </DisclosureSelect></label>}
              {r.check && <p className="worker-status">{durationDetails[scopes[r.id] ?? 'task']}</p>}
              <div className="remote-form-actions">
                <button disabled={locked} onClick={() => void act({ type: 'access', id: c.id, request: r.id, decision: 'reject' })}>{t('拒绝申请', 'Decline')}</button>
                <button disabled={locked} onClick={() => void act({ type: 'access', id: c.id, request: r.id, decision: 'inspect' })}>{t('核对目录', 'Check directory')}</button>
                {r.check && <button disabled={locked} onClick={e => ask({ type: 'grant', id: c.id, request: r.id,
                  ...(r.mode && { mode: r.mode }), scope: scopes[r.id] ?? 'task', check: r.check! }, e.currentTarget)}>
                  {r.mode ? t(`授权${modeNames[r.mode]}`, `Allow ${modeNames[r.mode]}`) : t('授权只读', 'Grant read access')}</button>}
              </div>
            </> : r.state !== 'rejected' && r.state !== 'revoked' && <div className="remote-form-actions">
              <button disabled={locked} onClick={e => ask({ type: 'access', id: c.id, request: r.id, decision: 'revoke' }, e.currentTarget)}>
                {t('撤销目录授权', 'Revoke directory')}</button>
            </div>}
          </LaunchDetails>)}
          {c.proposals.filter(p => !reviewKind || reviewKind === 'profiles' && p.state === 'pending').map(p => <LaunchDetails key={`${reviewKind}:${p.id}`} initiallyOpen={!!reviewKind} label={`${p.name} · ${p.state === 'pending'
            ? t('模板待审批', 'Profile pending') : p.state === 'approved' ? t('已批准', 'Approved') : t('已拒绝', 'Rejected')}`}>
            <code>{p.id}</code>
            <p className="worker-answer">{p.instructions}</p>
            {p.state === 'pending' && <div className="remote-form-actions">
              <button disabled={locked} onClick={() => void act({ type: 'profile', id: c.id, proposal: p.id, approve: false })}>{t('拒绝', 'Reject')}</button>
              <button disabled={locked} onClick={() => void act({ type: 'profile', id: c.id, proposal: p.id, approve: true })}>
                <Check size={14}/>{t('批准只读模板', 'Approve read-only profile')}</button>
            </div>}
          </LaunchDetails>)}
          {!reviewKind && <><LaunchDetails label={t('启动配置', 'Launch configuration')} tip={t('在派工方配置启动命令。切换协议只改变下方配置，不会更改授权。', 'Configure this command in the dispatching app. Switching protocol changes the configuration below, not access.')}>
          <div className="workbench-segmented worker-protocol" role="group" aria-label={t('接入方式', 'Connection method')}>
            {(['mcp', 'acp', 'run'] as const).map(id => <button type="button" key={id} aria-pressed={protocol === id}
              onClick={() => { setProtocols({ ...protocols, [c.id]: id }); setNotice(''); }}>
              {id === 'mcp' ? t('MCP · 工具调用', 'MCP · Tools') : id === 'acp' ? t('ACP · 原生成员', 'ACP · Agent') : t('CLI · 脚本调用', 'CLI · Scripts')}
            </button>)}
          </div>
          <p className="worker-status">{protocol === 'mcp'
            ? t('适合支持本机 MCP 的助手。导入时只合并新增服务，保留其他配置。', 'For assistants with local MCP support. Merge only the new server entry.')
            : protocol === 'acp' ? t('适合支持 ACP 的编排平台和编辑器。工作目录必须与授权项目一致。', 'For ACP orchestrators and editors. Use the authorized project directory.')
            : t('适合能运行本机命令的 Agent 和自动化脚本。每次启动读取一条 JSON 请求。', 'For shell-capable agents and scripts. One JSON request on stdin per invocation.')}</p>
          {protocol === 'mcp' && <label><span>{t('配置格式', 'Configuration format')}</span>
            <DisclosureSelect value={format} onChange={e => { setSingleServer({ ...singleServer, [c.id]: e.target.value === 'mcp' }); setNotice(''); }}>
              <option value="servers">{t('完整配置 · mcpServers', 'Full · mcpServers')}</option>
              <option value="mcp">{t('单个服务 · command / args', 'Single server · command / args')}</option>
            </DisclosureSelect></label>}
          {state.launchFallback && <p className="worker-status" role="alert">{t('固定入口不可用。当前配置使用安装路径，移动或升级后请重新复制。', 'Stable launch unavailable. Copy this installation-specific configuration again after moving or upgrading.')}</p>}
          <div className="worker-copy-actions">
            <div><SlidersHorizontal size={15}/><div><strong>{t('配置派工方', 'Configure the client')}</strong>
              <small>{format === 'servers' ? t('合并到现有的 mcpServers，保留其他服务。', 'Merge into mcpServers without replacing other services.')
                : format === 'mcp' ? t('添加本机 stdio 服务，分别填写命令和参数。', 'Enter the command and arguments for a local stdio server.')
                : format === 'acp' ? t('在编排器中添加 ACP Agent，选择已授权的项目。', 'Add an ACP agent and select an authorized project.')
                : t('将启动命令和参数交给本机脚本或 Skill。', 'Provide the command and arguments to your local script or skill.')}</small></div>
            {button(t('复制启动配置', 'Copy launch configuration'), <Copy size={15}/>, () => void bridge.copyText(config)
              .then(() => setNotice(t('已复制启动配置', 'Launch configuration copied')))
              .catch(() => setError(t('复制失败', 'Copy failed'))))}</div>
            <div><MessageSquare size={15}/><div><strong>{t('发给 Agent 的提示词', 'Prompt for your agent')}</strong>
              <small>{t('配置后粘贴到对话里，只检查接入，不派工。', 'Paste into chat after setup to check access without dispatching.')}</small></div>
            {button(t('复制提示词', 'Copy prompt'), <Copy size={15}/>, () => void bridge.copyText(workerPrompt(protocol, language === 'zh'))
              .then(() => setNotice(t('已复制提示词，发给已配置的 Agent 即可检查接入。', 'Prompt copied. Send it to your configured agent to check setup.')))
              .catch(() => setError(t('复制失败', 'Copy failed'))))}</div>
          </div>
          <LaunchDetails label={t('查看配置与本机指南', 'View configuration and local guide')}>
          <div className="external-connector-config"><code>{config}</code>
          </div>
          <div className="external-connector-row-heading">
            <strong>{t('含本机路径，请勿公开', 'Contains local paths. Keep private.')}</strong>
            <button type="button" disabled={locked} onClick={() => void bridge.copyText(workerGuide(format, config, firstWorker))
              .then(() => setNotice(t('已复制本机指南，请勿公开分享。', 'Local guide copied. Keep it private.')))
              .catch(() => setError(t('复制失败', 'Copy failed')))}>
              <Copy size={14}/>{t('复制 Agent 指南', 'Copy agent guide')}</button>
          </div>
          <p className="worker-status">{t('本机测试仅检查配对与授权。', 'The local test only checks pairing and access. ')}
            {protocol === 'acp' ? t('在派工方确认 initialize 和 session/new 成功。', 'Check initialize and session/new in the client.')
              : protocol === 'run' ? t('先运行 discover，确认返回授权项目。', 'Run discover and verify authorized projects.')
              : t('刷新派工方工具列表，确认出现 dfsc_discover。若缺失，检查启动路径与 MCP 握手日志。', 'Refresh client tools and look for dfsc_discover. If missing, check paths and MCP handshake logs.')}</p>
          </LaunchDetails>
          </LaunchDetails>
          {state.binding && <LaunchDetails label={t('协作署名与外观', 'Signature and appearance')}
            tip={t('只改变后续派工消息的署名和样式，不影响历史消息或连接权限。', 'Only changes future message signatures and styling, not history or permissions.')}>
            <WorkerAppearanceEditor key={c.revision} client={c} zh={language === 'zh'} locked={locked}
              save={appearance => void act({ type: 'appearance', id: c.id, revision: c.revision, binding: state.binding!, appearance })}/>
          </LaunchDetails>}
          {state.binding && c.listening && <RetentionTrust key={`${state.binding}:${c.revision}:${c.retentionKey ?? ''}`}
            zh={language === 'zh'} pinned={c.retentionKey} locked={locked}
            save={publicKey => void act({ type: 'retention-trust', id: c.id, revision: c.revision, binding: state.binding!, publicKey })}/>}
          </>}
          </ConnectionDetails>
        </article>;
      })}
    </section>}
    {home && !reviewKind && <div className="worker-preferences">
      {onStorage && <button type="button" disabled={locked} onClick={onStorage}>
        <Layers size={15}/>{t('管理派工存储', 'Manage worker storage')}<ChevronRight size={14}/></button>}
      {state?.binding && <Inventory key={`${state.binding}:${generation.current}`} bridge={bridge} binding={state.binding} index={index} zh={language === 'zh'}/>}
      {state?.enabled && <div className="worker-summary-setting">
        <div>
          <label className="worker-switch">{t('日常会话中的外部活动', 'External activity in daily chats')}
            <button type="button" role="switch" aria-checked={state.summaries} disabled={locked}
              className={`cap-switch${state.summaries ? ' on' : ''}`}
              onClick={() => void act({ type: 'summaries', enabled: !state.summaries })}><span/></button>
          </label>
          <p className="worker-status">{t('左栏最多显示 3 条任务，关闭后仍保留待办提醒。',
            'Show up to 3 external tasks in the sidebar. Pending alerts stay visible when off.')}</p>
        </div>
        <ActivityPreview enabled={state.summaries} zh={language === 'zh'}/>
      </div>}
    </div>}
    {state?.enabled && (step === 'mode' || step === 'projects') && <div className="worker-pick">
      <div className="remote-section-heading">
        <button disabled={busy} className="remote-text-action" onClick={() => {
          if (confirmation) close();
          else if (step === 'projects') go('mode');
          else go(state.clients.length ? 'agents' : 'home');
        }}><ChevronLeft size={14}/>{t('上一步', 'Back')}</button>
        <span className="worker-status">{confirmation ? '4 / 4' : step === 'mode' ? '2 / 4' : '3 / 4'}</span>
        <button disabled={busy} className="remote-text-action" onClick={() => { setConfirmation(undefined); resetDraft(); go('home'); }}>{t('退出配对', 'Exit setup')}</button>
      </div>
      <h3 tabIndex={-1} ref={stepHeading}><WorkerMark preset={preset}/>{confirmation?.type === 'pair' ? <>
        {t('核对授权', 'Review access')} · <bdi>{confirmation.name}</bdi>
        <span className="worker-review-mode">{modes.find(m => m.id === mode)?.title}</span></>
        : step === 'mode' ? t('选择工作方式', 'Choose a work mode') : `${name} · ${modes.find(m => m.id === mode)?.title}`}</h3>
      {step === 'mode' && <div className="worker-mode-options">
        <label><span>{t('连接名称', 'Connection name')}</span><input disabled={!allowPair} maxLength={64} placeholder={t('例如：我的助手', 'e.g. My assistant')}
          value={name} onChange={e => setName(e.target.value)}/></label>
        {modes.map(({id, Icon, title, detail}) => <button key={id} disabled={!allowPair || !name.trim()} onClick={() => {
          if (mode !== id) resetDraft(preset, name, id, true);
          go('projects');
        }}><Icon size={19}/><span><strong>{title}</strong><small>{detail}</small></span><ChevronRight size={15}/></button>)}
      </div>}
    </div>}
    {state?.enabled && <form hidden={step !== 'projects' || !!confirmation} className="external-connector-form" onSubmit={event => {
      event.preventDefault();
      if (step === 'projects' && allowPair && valid && name.trim() && state.binding) ask({ type: 'pair', preset, name: name.trim(), model,
        ...(trusted && { trustedAccess: bulkAccess }),
        ...(repairs && { policy }),
        ...(createProjects && { createProjects }),
        ...(builtins.length !== workerBuiltins.length && { builtins }),
        ...templateSelection(custom, state),
        ...(requestLimit && { requestLimit: Number(requestLimit) }),
        ...(dailyLimit && { dailyLimit: Number(dailyLimit) }),
        ...(routes.length && { routes }), ...(poolDefault && { poolDefault }),
        projects: selected, background, scratch, onDemand, expireReplies, ...(cleanup && { cleanup }), recordConversation, binding: state.binding }, event.currentTarget.querySelector('button[type=submit]')!);
    }}>
      <fieldset className="remote-scope worker-projects" disabled={!allowPair}>
        <legend>{t('项目范围', 'Project scope')}<WorkerTip label={t('项目授权规则', 'Project access rules')}
          text={t('完全信任会跟随 DFSC 项目清单：移除即撤权，同路径重建后自动恢复。其他范围需要重新授权。已有会话需另行授权。', 'Full trust follows DFSC projects. Removal revokes access, and rebuilding at the same path restores it. Other scopes require a new grant. Existing sessions need separate permission.')}/></legend>
        <ProjectScopeTabs zh={language === 'zh'} value={scopeMode} change={setScopeMode} descriptions={{
          manual: t('只授权手动选择的项目', 'Only projects you select'),
          current: t(`仅限当前 ${state.projects.length} 个项目`, `Only the ${state.projects.length} current projects`),
          trusted: t('自动包含未来新增项目', 'Include future projects automatically'),
        }}/>
        {!manual && mode === 'custom' && <DisclosureSelect aria-label={t('统一项目权限', 'Access for all projects')} value={bulkAccess}
          onChange={e => setBulkAccess(e.target.value as typeof bulkAccess)}>
          <option value="read">{t('只读分析', 'Read only')}</option>
          <option value="isolated">{t('允许隔离接手', 'Allow isolated takeover')}</option>
          <option value="repair">{t('隔离接手与修复提案', 'Takeover and repair proposals')}</option>
        </DisclosureSelect>}
        {!state.projects.length && !trusted && <p>{t('暂无项目。可在高级设置中选择临时空间或按需申请目录。', 'No projects. Choose scratch space or directory requests in advanced settings.')}</p>}
        {state.projects.length > 0 && <details className="worker-project-list" open={manual}>
        <summary><DisclosureChevron/>{t(`项目清单 · ${state.projects.length}`, `Project list · ${state.projects.length}`)}</summary>
        {state.projects.map((path, i) => {
          if (!manual) return <bdi key={path}>{path}</bdi>;
          const project = selected.find(p => p.path === path);
          return <div className="worker-project" key={path}>
            <label><input type="checkbox" aria-label={path} checked={!!project} onChange={e =>
              setProjects(e.target.checked ? [...selected, projectDraft(path, i)] : selected.filter(p => p !== project))}/>
              <span><strong>{path.split(/[\\/]/u).pop() || path}</strong><small><bdi dir="ltr">{path}</bdi></small></span></label>
            {project && <>
              {mode === 'custom' && <div className="worker-project-access"><DisclosureSelect aria-label={`${t('项目权限', 'Access')} · ${path}`}
                value={project.repairs ? 'repair' : project.isolated ? 'isolated' : 'read'}
                onChange={e => setProjects(selected.map(item => item !== project ? item : { ...item,
                  isolated: e.target.value !== 'read', repairs: e.target.value === 'repair' }))}>
                <option value="read">{t('只读分析', 'Read only')}</option>
                <option value="isolated">{t('允许隔离接手', 'Allow isolated takeover')}</option>
                <option value="repair">{t('隔离接手与修复提案', 'Takeover and repair proposals')}</option>
              </DisclosureSelect></div>}
              {project.isolated && <small>{t('允许创建 Git 分支和工作树。仅在隔离工作树派工时可原生接手。', 'Allows Git branches and worktrees. Native takeover requires dispatch in an isolated worktree.')}</small>}
            </>}
          </div>;
        })}
        </details>}
        {mode !== 'read' && <div className="worker-access-line">
          {t('允许新建项目', 'Allow project creation')}
          <WorkerTip label={t('新建项目范围', 'Project creation limits')}
            text={t(`${name} 可在专属目录中自行创建最多 ${workerCreationLimit} 个 Git 项目，不能指定任意路径。`, `${name} can create up to ${workerCreationLimit} Git projects in a dedicated folder, not at arbitrary paths.`)}/>
          <Switch label={t('允许新建项目', 'Allow project creation')} active={createProjects} disabled={!allowPair} change={() => setCreateProjects(!createProjects)}/>
        </div>}
      </fieldset>
      {(repairs || mode === 'collaborate' || mode === 'delegate') && <fieldset className="remote-scope worker-policy" disabled={!allowPair}>
        <legend>{t('执行权限', 'Permissions')} <WorkerTip label={t('审批范围', 'Approval scope')}
          text={t('仅适用于新会话的修复模板。会话内调整不改变此预设。', 'Only applies to Repair in new sessions. Session changes do not change this preset.')}/></legend>
        <div className="worker-fields">
          <div className="worker-permission"><span>{t('新会话审批', 'New session approvals')}</span>
            <PermissionPicker preset={policy.preset} language={language === 'zh' ? 'zh' : 'en'} supported disabled={!allowPair}
              descriptions={repairDescriptions(language === 'zh', policy.reviewer === 'caller' ? name : t('你', 'you'))}
              onSelect={async preset => setPolicy({ ...policy, preset })}/></div>
          {policy.preset !== 'full-access' && <label><span>{t('审批人', 'Reviewer')}</span><DisclosureSelect value={policy.reviewer}
            onChange={e => setPolicy({ ...policy, reviewer: e.target.value as WorkerPolicy['reviewer'] })}>
            <option value="caller">{name}</option><option value="local">{t('我自己', 'Me')}</option>
          </DisclosureSelect></label>}
        </div>
        <p className="worker-status">{policyDetail(policy)}</p>
      </fieldset>}
      <fieldset className="remote-scope" disabled={!allowPair}>
        <legend>{t('模型授权', 'Model access')} <WorkerTip label={t('模型来源', 'Model sources')}
          text={t('备选来自模型路由中的百工模型池。只授权选中的模型，切换时不转发历史对话。', 'Alternatives come from the worker pool. Switching starts fresh context.')}/></legend>
        <WorkerModelAccess zh={language === 'zh'} available={state.routes} value={{ model, preferred: poolDefault, routes }}
          manage={onModels} change={next => { setModel(next.model); setPoolDefault(next.preferred); setRoutes(next.routes); }}/>
      </fieldset>
      <button type="button" className="permission-approval-disclosure" aria-expanded={advanced} disabled={locked}
        onClick={() => setAdvanced(!advanced)}><DisclosureChevron/>{t('高级设置', 'Advanced settings')}</button>
      {!advanced && <p className="worker-status">{summary}</p>}
      <details ref={options.details}><summary hidden>{t('高级设置', 'Advanced settings')}</summary>
      <div ref={options.body} inert={!advanced}><div className="worker-launch worker-advanced">
      <section>
      <strong>{t('模型请求额度', 'Model request limits')}<WorkerTip label={t('额度如何计算', 'How requests count')}
        text={t('此连接下所有模型合计，每次请求计一次，不按费用或 Token 计算。滚动上限看最近 24 小时，累计上限不会每天重置。留空仍受常规配额限制。', 'Counts requests across models on this connection, not cost or tokens. The rolling window covers the past 24 hours. Lifetime usage never resets daily. Standard quotas still apply.')}/></strong>
      <div className="worker-fields">
        {poolDefault && <label><span>{t('本机私聊模型', 'Private chat model')}</span><DisclosureSelect value={model} disabled={!allowPair} onChange={e => setModel(e.target.value)}>
          <option value="step-5">Step 5</option><option value="step-3.7-flash">Step 3.7 Flash</option>
        </DisclosureSelect></label>}
        <label><span>{t('滚动 24 小时请求上限', 'Rolling 24h request limit')}</span>
          <input type="number" min={1} max={1000000} step={1} disabled={!allowPair}
            placeholder={t('仅按常规配额', 'Standard quotas only')} value={dailyLimit}
            onChange={e => setDailyLimit(e.target.value)}/></label>
        <label><span>{t('累计模型请求上限', 'Lifetime model request limit')}</span>
          <input type="number" min={1} max={1000000} step={1} disabled={!allowPair}
            placeholder={t('仅按常规配额', 'Standard quotas only')} value={requestLimit}
            onChange={e => setRequestLimit(e.target.value)}/></label>
      </div>
      </section>
      <section>
        <strong>{t('派工模板', 'Worker templates')}<WorkerTip label={t('模板用途', 'About templates')}
          text={t('可多选，至少保留一个。通用处理日常任务，探索梳理项目，审查检查改动，验证核对结果。ACP 默认使用排在最前的已选模板。', 'Select one or more roles for general tasks, exploration, change review or validation. ACP defaults to the first enabled role in the list.')}/>
          <small role="status">{builtins.length || selectedTemplates.length ? `${t('ACP 默认', 'ACP default')} · ${builtins.length ? builtinNames[builtins[0]] : selectedTemplates[0]?.name}` : t('至少选择一个模板', 'Select at least one worker')}</small></strong>
        <div className="worker-role-grid">
        {workerBuiltins.map(id => <button key={id} type="button" aria-pressed={builtins.includes(id)} disabled={!allowPair}
          data-tooltip={id} onClick={() => setBuiltins(workerBuiltins.filter(key => builtins.includes(key) !== (key === id)))}>
          {builtinNames[id]}<Check size={14} aria-hidden="true"/></button>)}
        {state.templates?.map(item => <button key={item.id} type="button" aria-pressed={custom.includes(item.id)}
          disabled={!allowPair || custom.length >= 16 && !custom.includes(item.id)}
          onClick={() => setCustom(custom.includes(item.id) ? custom.filter(id => id !== item.id) : [...custom, item.id])}>
          {item.name}<Check size={14} aria-hidden="true"/></button>)}
        </div>
      </section>
      <section>
      <strong>{t('工作空间', 'Workspaces')}</strong>
      <div className="worker-access-line">{t('允许独立临时空间', 'Allow separate scratch spaces')}
        <WorkerTip label={t('临时空间用途', 'About scratch spaces')} text={t('无需指定已有项目，在独立的空目录中执行任务。不会因此获得其他项目的访问权。', 'Run in an empty directory without selecting a project. This grants no access to other projects.')}/>
        <Switch label={t('允许独立临时空间', 'Allow separate scratch spaces')} active={scratch} disabled={!allowPair} change={() => setScratch(!scratch)}/></div>
      <div className="worker-access-line">{t('允许申请其他目录', 'Allow requests for other directories')}
        <WorkerTip label={t('目录申请流程', 'Directory requests')} text={t('默认只读。开发申请和每批补丁都需你另行批准。', 'Defaults to read only. Development requests and each patch batch require your approval.')}/>
        <Switch label={t('允许申请其他目录', 'Allow requests for other directories')} active={onDemand} disabled={!allowPair} change={() => setOnDemand(!onDemand)}/></div>
      {!!selected.length && <>
      <div className="worker-access-line">
        <button type="button" className="permission-approval-disclosure" aria-expanded={showAliases} onClick={() => setShowAliases(!showAliases)}>
          <DisclosureChevron/>{t(`项目别名 · ${selected.length}`, `Project aliases · ${selected.length}`)}</button>
        <WorkerTip label={t('别名有什么用', 'What are aliases?')} text={t('派工方可以用短名指定项目。例如将 project-3 改为 step-test，派工时就能用 step-test。不会修改文件夹、隐藏路径或改变权限。', 'Callers can target a project by a short name such as step-test. This does not rename folders, hide paths or change permissions.')}/>
        {!showAliases && <small>{aliasesValid ? t('可直接使用默认值', 'Defaults work as is') : t('请检查别名', 'Check aliases')}</small>}
      </div>
      <details ref={aliases.details}><summary hidden>{t('项目别名', 'Project aliases')}</summary>
      <div ref={aliases.body} inert={!showAliases}>
      {selected.map(p => <label className="worker-alias" key={p.path}>
        <span title={p.path}>{p.path.split(/[\\/]/u).pop() || p.path}</span>
        <input disabled={!allowPair} maxLength={64} value={p.alias} onChange={e =>
          manual ? setProjects(selected.map(item => item === p ? { ...p, alias: e.target.value } : item))
            : setBulkAliases({ ...bulkAliases, [p.path]: e.target.value })}/></label>)}
      </div></details></>}
      </section>
      <section>
      <strong>{t('后台与会话记录', 'Background and history')}</strong>
      <div className="worker-access-line">{t('允许无窗口后台启动', 'Allow windowless launch')}
        <WorkerTip label={t('后台启动条件', 'Background launch')} text={t('DFSC 未运行时，允许派工方在后台启动它，不打开主窗口。', 'Allow the caller to start DFSC without opening its main window when the app is not running.')}/>
        <Switch label={t('允许无窗口后台启动', 'Allow windowless launch')} active={background} disabled={!allowPair} change={() => setBackground(!background)}/></div>
      <div className="worker-access-line">{t('保留协作会话', 'Keep collaboration history')}
        <WorkerTip label={t('记录哪些内容', 'What gets recorded')} text={t('在本机加密保存派工原文、公开回复和工具状态。下方保留策略决定验收后何时回收。', 'Encrypt requests, public replies and tool status locally. Retention determines when to remove records after acceptance.')}/>
        <Switch label={t('保留协作会话', 'Keep collaboration history')} active={recordConversation} disabled={!allowPair} change={() => setRecordConversation(!recordConversation)}/></div>
      <div className="worker-fields">
        <label><span>{t('会话保留策略', 'History retention')}</span>
          <DisclosureSelect disabled={!allowPair} value={retention} onChange={e => setRetention(e.target.value)}>
            <option value="7">{t('自动回收 · 验收后 7 天', 'Automatic · 7 days after acceptance')}</option>
            <option value="1">{t('短期保留 · 验收后 24 小时', 'Short · 24 hours after acceptance')}</option>
            <option value="keep">{t('长期保留', 'Keep indefinitely')}</option>
            <option value="custom">{t('自定义天数', 'Custom duration')}</option>
            <option value="replies">{t('仅回收公开回答 · 验收后 7 天', 'Replies only · 7 days after acceptance')}</option>
          </DisclosureSelect>
        </label>
        {retention === 'custom' && <label><span>{t('保留天数', 'Days to keep')}</span>
          <input type="number" min={1} max={365} required disabled={!allowPair} value={customDays} onChange={e => setCustomDays(e.target.value)}/></label>}
      </div>
      {cleanup && <>
        <p className="worker-status">{t('没有接管、标签或修复记录的已验收会话进入回收站，24 小时内可恢复。工程文件不受影响。',
          'Accepted tasks without takeovers, labels or edits go to Trash for 24 hours. Files are kept.')}</p>
        <div className="worker-access-line"><span>{t(`允许 ${name} 在验收时提前移入回收站`, `Allow ${name} to move tasks to Trash at acceptance`)}</span>
          <Switch label={t(`允许 ${name} 在验收时提前移入回收站`, `Allow ${name} to move tasks to Trash at acceptance`)} active={callerCleanup} disabled={!allowPair} change={() => setCallerCleanup(!callerCleanup)}/></div>
      </>}
      </section>
      </div></div></details>
      {!aliasesValid && <p className="remote-stage-error">{t(`最多 ${workerProjectLimit} 个项目。高级设置中的别名需唯一，以英文字母开头，可含数字、短横线和下划线。`,
        `Up to ${workerProjectLimit} projects. Advanced aliases must be unique, starting with a letter; use letters, numbers, hyphens and underscores.`)}</p>}
      {!limitValid && <p className="remote-stage-error">{t('高级设置中的请求上限须为 1 至 1000000 的整数。', 'Advanced request limit must be an integer from 1 to 1000000.')}</p>}
      {!daysValid && <p className="remote-stage-error">{t('保留天数须为 1 至 365 的整数。', 'Enter 1 to 365 whole days.')}</p>}
      {!advanced && !builtins.length && !custom.length && <p className="remote-stage-error">{t('请在高级设置中选择模板。', 'Choose a worker in advanced settings.')}</p>}
      <div className="remote-form-actions">
        <span className="worker-status" role="status">{state.clients.length >= 16 ? t('已达到 16 个连接上限', 'Connection limit reached')
          : !state.binding ? t('请先登录', 'Sign in first') : !name.trim() ? t('选择派工方或填写连接名称', 'Choose an agent or enter a name')
          : !hasScope ? t('选择项目，或在高级设置中指定其他范围', 'Choose a project or another scope in advanced settings')
          : selected.length > workerProjectLimit ? t(`最多选择 ${workerProjectLimit} 个项目`, `Select up to ${workerProjectLimit} projects`)
          : [trusted ? t('完全信任 · 含未来项目', 'Full trust · includes future projects') : selected.length > 0 && t(`已选 ${selected.length} 个项目`, `${selected.length} projects selected`),
            createProjects && t('允许新建项目', 'Project creation allowed'),
            !trusted && !selected.length && !createProjects && t('未授权已有项目', 'No existing projects granted')].filter(Boolean).join(' · ')}</span>
        <button type="submit" className="primary" disabled={!allowPair || !valid || !name.trim()}>
        <Link2 size={14}/>{t('配对连接', 'Pair connection')}</button></div>
    </form>}
    {connection && client && <dialog ref={connectionDialog} className="small-dialog worker-connection-dialog"
      aria-labelledby="worker-connection-title" onCancel={event => { event.preventDefault(); if (!busy || testing) close(); }}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
      <header><h2 id="worker-connection-title">{testing ? t('测试连接', 'Test connection')
        : rotating ? t('轮换凭据', 'Rotate credentials') : t('撤销连接', 'Revoke connection')}</h2>
        <span><WorkerMark preset={client.preset} avatar={client.appearance?.avatar}/><bdi>{client.name}</bdi><small>{client.id.slice(0, 8)}</small></span>
      </header>
      {testing ? <>
        <strong role="status" className={busy ? '' : error ? 'remote-danger' : 'is-passed'}>
          {busy ? t('正在核对凭据并查询本机授权…', 'Checking credentials and local access…')
            : error ? t('连接测试未通过', 'Connection test failed') : t('本机连接测试通过，未调用模型。', 'Local connection verified without a model request.')}
        </strong>
        <dl>{[t('连接文件', 'Connection file'), t('本机凭据', 'Local credentials'), t('授权查询', 'Access query')].map((label, i) =>
          <div key={label}><dt>{label}</dt><dd>{busy ? t('检测中', 'Checking')
            : !error || i < failedCheck ? <span className="is-passed"><Check size={14}/>{t('通过', 'Passed')}</span>
            : failedCheck === i ? <span className="remote-danger">{t('失败', 'Failed')}</span>
            : failedCheck < 0 ? t('未确认', 'Unconfirmed') : t('未检测', 'Not checked')}</dd></div>)}</dl>
        <p>{t('仅验证 DFSC 本机链路，不代表外部 Agent 已加载工具。', 'This local check does not verify that the external agent loaded its tools.')}</p>
      </> : <>
        <strong className="remote-danger"><ShieldAlert size={16}/>{t('此连接正在执行的任务会停止。', 'Active tasks on this connection will stop.')}</strong>
        {!!affected?.length && <p>{t('运行中或状态未确认', 'Running or unconfirmed')} · {affected.map(r => r.title || r.taskId.slice(0, 8)).join('、')}</p>}
        <dl>
          <div><dt>{rotating ? t('保留授权', 'Access kept') : t('撤销授权', 'Access revoked')}</dt>
            <dd>{[...client.projects.map(p => p.alias || p.path), client.createProjects && t('新建项目', 'Project creation'),
              client.scratch && t('临时空间', 'Scratch'), client.onDemand && t('按需申请', 'Access requests')].filter(Boolean).join(' · ') || t('无项目', 'No projects')}</dd></div>
          <div><dt>{t('旧凭据', 'Old credentials')}</dt><dd>{t('立即失效', 'Invalidated')}</dd></div>
          <div><dt>{t('历史与文件', 'History and files')}</dt><dd>{t('保留在本机', 'Kept locally')}</dd></div>
        </dl>
        {rotating ? <>
          <p>{t('新凭据不继承临时授权、申请或旧任务的结果访问权。', 'New credentials do not inherit temporary grants, requests or access to old results.')}</p>
          <p>{t('轮换后，复制新的「启动配置」替换派工方的旧配置，再重新连接。', 'After rotation, replace the caller’s launch configuration with the new one and reconnect.')}</p>
        </> : <p>{t('该 Agent 将无法再通过此连接派工或读取结果。恢复访问需要重新配对。', 'The agent can no longer dispatch or read results through this connection. Pair again to restore access.')}</p>}
      </>}
      {error && <p className="remote-danger" role="alert">{error}</p>}
      <div className="button-row">
        <button disabled={busy && !testing} onClick={close}>{testing || error ? t('关闭', 'Close') : t('取消', 'Cancel')}</button>
        {testing ? <button disabled={busy} onClick={() => void act(connection)}><RefreshCw size={14}/>{t('重新测试', 'Retest')}</button>
          : !error && <button disabled={busy} className={rotating ? 'primary' : 'remote-danger'} onClick={() => void act(connection)}>
            {rotating ? <KeyRound size={14}/> : <Unlink size={14}/>}
            {rotating ? t('确认轮换', 'Rotate') : t('确认撤销', 'Revoke')}</button>}
      </div>
    </dialog>}
    <details className="remote-confirmation" ref={disclosure.details} onKeyDown={e => {
      if (e.key === 'Escape' && confirmation && !busy) { e.preventDefault(); close(); }
    }}>
      <summary hidden>{t('确认配对操作', 'Confirm pairing change')}</summary>
      <div ref={disclosure.body} inert={!confirmation}><div className="remote-confirmation-content">
        {confirmation?.type !== 'pair' && <strong>{confirmation?.type === 'revoke-other-bindings' ? t('撤销其他登录和渠道的全部连接？', 'Revoke all connections for other logins and channels?')
          : target ? `${target.name} · ${target.id.slice(0, 8)}` : t('关闭百工接入？', 'Disable worker access?')}</strong>}
        {confirmation?.type === 'grant' ? <>
          <p>{modeNames[confirmation.mode ?? 'read']} · {scopeNames[confirmation.scope]} · {channel}</p>
          {confirmation.mode && <p>{modeDetails[confirmation.mode]}</p>}
          <p><bdi dir="ltr">{directory?.cwd}</bdi></p>
          <p>{durationDetails[confirmation.scope]}</p>
          <p>{t('允许读取此目录下的文件并向模型服务发送内容，可能产生费用。不加入日常项目。',
            'Files under this directory may be sent to the model service and incur charges. Not added to daily projects.')}</p>
        </> : confirmation?.type === 'access' ? <>
          <p><bdi dir="ltr">{directory?.cwd}</bdi></p>
          <p>{t('撤销将停止此连接的所有在途任务，不删除目录。', 'Revocation stops all active tasks on this connection without deleting the directory.')}</p>
        </> : confirmation?.type === 'pair' ? <div className="worker-review" ref={review} tabIndex={-1}>
          <section>
            <h4><Folders size={16}/>{t('项目与权限', 'Projects and access')}</h4>
            <dl>
              {confirmation.trustedAccess && <><dt>{t('项目范围', 'Project scope')}</dt><dd>
                <strong>{t('完全信任 · 当前和未来的 DFSC 项目', 'Full trust · current and future DFSC projects')}</strong>
                <p>{confirmation.trustedAccess === 'repair' ? t('允许隔离接手与修复提案。', 'Isolated takeover and repair proposals allowed.')
                  : confirmation.trustedAccess === 'isolated' ? t('允许隔离接手。', 'Isolated takeover allowed.') : t('仅只读分析。', 'Read only.')}
                  {t('移除即撤权，同路径重建后自动恢复授权。不包含已有会话。', ' Removal revokes access. Rebuilt folders regain access at the same path. Existing sessions are excluded.')}</p>
              </dd></>}
              <dt>{t('执行权限', 'Execution')}</dt>
              <dd>{confirmation.policy ? <>
                <strong className={confirmation.policy.preset === 'full-access' ? 'worker-review-full' : undefined}>
                  {confirmation.policy.preset === 'full-access' && <ShieldAlert size={15}/>}
                  {policyLabel(confirmation.policy, confirmation.name)}</strong>
                <p>{policyDetail(confirmation.policy)}</p>
                {confirmation.policy.reviewer === 'caller' && confirmation.policy.preset !== 'full-access' &&
                  <p>{t('持凭据的派工方可查看差异并自行批准。待审改动也可由你在本机审批。', 'Credential holders can inspect and approve their own patches. You can also review pending changes locally.')}</p>}
              </> : t('不允许派工方修复代码', 'No repairs by the caller')}</dd>
              {confirmation.projects.length > 0 && <><dt>{t('已有项目', 'Projects')}</dt><dd>
            {(['repair', 'takeover', 'read'] as const).map(scope => {
              const group = confirmation.projects.filter(p => (p.repairs ? 'repair' : p.isolated ? 'takeover' : 'read') === scope);
              if (!group.length) return null;
              return <details className="worker-project-list" key={scope} open={confirmation.projects.length <= 3}>
                <summary><DisclosureChevron/><strong>{scope === 'repair' ? t('隔离修复', 'Isolated repairs') : scope === 'takeover'
                  ? t('只读与隔离接手', 'Read and isolated takeover') : t('只读', 'Read only')}</strong>
                  · {t(`${group.length} 个项目`, `${group.length} projects`)}</summary>
                {group.map(p => <div key={p.path}><bdi dir="ltr">{p.path}</bdi><bdi dir="ltr">{p.alias}</bdi></div>)}
              </details>;
            })}
              {confirmation.projects.some(p => p.isolated) && <p>{t('可在源仓库注册分支和工作树，不自动合并或删除。', 'May register branches and worktrees in the source repo. No automatic merge or removal.')}</p>}
              </dd></>}
              <dt>{t('新建项目', 'Creation')}</dt>
              <dd>{confirmation.createProjects ? <>
                {t(`最多 ${workerCreationLimit} 个 Git 仓库 · 无需逐次确认`, `Up to ${workerCreationLimit} Git repositories without creation prompts`)}
                <p>{t('仅限专属目录，可派发隔离修复。断开连接后保留文件。', 'Dedicated directory only. Isolated repairs allowed. Files remain after disconnecting.')}</p>
              </> : t('不允许', 'Not allowed')}</dd>
              {confirmation.scratch && <><dt>{t('临时空间', 'Scratch')}</dt><dd>{t('每个任务可创建空白临时目录', 'An empty directory per task')}</dd></>}
              {confirmation.onDemand && <><dt>{t('其他目录', 'Other folders')}</dt><dd>
                {confirmation.trustedAccess === 'repair' ? t('可申请只读、隔离开发或原目录开发', 'May request read-only, isolated or in-place development')
                  : confirmation.projects.some(p => p.repairs) ? t('可申请只读或隔离开发', 'May request read-only or isolated development')
                  : t('仅可申请只读访问', 'Read-only requests only')}
                <p>{t('每个申请和每批开发补丁均需本机批准。', 'Each request and patch batch requires local approval.')}</p>
              </dd></>}
            </dl>
          </section>
          <section>
            <h4><Cpu size={16}/>{t('运行与费用', 'Runtime and costs')}</h4>
            <dl>
              <dt>{t('模型', 'Model')}</dt>
              <dd>{confirmation.poolDefault ? <>{t('默认派工', 'Default worker')} · <span>{routeLabel(confirmation.poolDefault)}</span></> : `${confirmation.model} · ${channel}`}
                {confirmation.routes?.filter(id => id !== confirmation.poolDefault).map(id => <p key={id}>{t('备选', 'Alternative')} · {routeLabel(id)}</p>)}
                {confirmation.poolDefault && <p>{t('本机私聊', 'Private chat')} · {confirmation.model} · {channel}</p>}
                <p>{t('读取的内容会发送给模型服务，可能产生费用。', 'Read content is sent to the model service and may incur charges.')}</p></dd>
              <dt>{t('内置模板', 'Workers')}<WorkerTip label={t('模板标识', 'Worker IDs')} text={templates(confirmation.builtins)}/></dt>
              <dd>{[...(confirmation.builtins ?? workerBuiltins).map(id => builtinNames[id]), ...selectedTemplates.map(item => item.name)].join(' / ')} · ACP: {(confirmation.builtins ?? workerBuiltins)[0] ?? selectedTemplates[0]?.name}</dd>
              <dt>{t('后台启动', 'Background')}</dt><dd>{confirmation.background ? t('允许', 'Allowed') : t('不允许', 'Not allowed')}</dd>
              {confirmation.dailyLimit && <><dt>{t('滚动 24 小时', 'Rolling 24h')}</dt><dd>
                {t(`所有模型合计 ${confirmation.dailyLimit} 次请求`, `${confirmation.dailyLimit} requests across all models`)}
              </dd></>}
              {confirmation.requestLimit && <><dt>{t('请求上限', 'Request limit')}</dt><dd>
                {t(`累计最多 ${confirmation.requestLimit} 次模型请求，不限制费用`, `Up to ${confirmation.requestLimit} model requests, not a spending cap`)}
                <p>{t('含返工和接管追问。轮换凭据不重置，异常退出可能扣除未用预留。', 'Includes rework and private follow-ups. Credential rotation does not reset the limit. Interrupted runs may forfeit unused reservations.')}</p>
              </dd></>}
            </dl>
          </section>
          <section>
            <h4><History size={16}/>{t('会话与数据', 'History and data')}</h4>
            <dl>
              <dt>{t('协作记录', 'Timeline')}</dt>
              <dd>{confirmation.recordConversation ? <>
                {t('本机加密保存派工原文、公开回复和工具状态', 'Requests, public replies and tool status are encrypted locally')}
                <p>{t('新派工原文可能含敏感内容。首次保存后，旧版无法打开此账本。', 'Requests may contain sensitive data. Older versions cannot open this ledger after the first save.')}</p>
              </> : t('不记录协作时间线', 'Timeline off')}</dd>
              <dt>{t('自动回收', 'Retention')}</dt>
              <dd>{confirmation.cleanup ? <>
                <div className="worker-review-flow">
                  <span>{t(`验收 ${confirmation.cleanup.days} 天后`, `${confirmation.cleanup.days} days after acceptance`)}</span><ArrowRight size={13}/>
                  <span>{t('回收站 24 小时', '24 hours in Trash')}</span><ArrowRight size={13}/>
                  <span>{t('永久清除', 'Permanent deletion')}</span>
                </div>
                {confirmation.cleanup.caller && <p>{t('派工方可在验收时提前移入回收站。', 'The caller may move eligible tasks to Trash at acceptance.')}</p>}
                <p>{t('仅清除符合条件的派工原文、回答和工具记录。保留回执和工程文件。', 'Only eligible requests, replies and tool events are removed. Receipts and project files remain.')}</p>
              </> : confirmation.expireReplies ? <>
                {t('调用方验收 7 天后可自动清除公开回答，不可撤销', 'Public replies may be permanently removed 7 days after caller acceptance')}
                <p>{t('保留账本记录、私聊和工作目录。', 'Ledger entries, private messages and working directories remain.')}</p>
              </> : t('长期保留', 'Keep indefinitely')}</dd>
            </dl>
          </section>
          <section>
            <h4><KeyRound size={16}/>{t('持有凭据的本机进程都能派工并获取结果', 'Any local process with the credentials can dispatch tasks and read results')}</h4>
            <p>{t('预设不验证软件身份，第三方兼容性尚未验证。', 'Presets do not verify app identity. Third-party compatibility is unverified.')}</p>
          </section>
        </div> : confirmation?.type === 'revoke-other-bindings' ? <p>{t('仅保留当前登录和渠道的连接。其他连接的授权、申请与模板将失效，需重新配对。保留历史与工程文件。',
          'Only connections for this login and channel remain. All other grants, requests and profiles expire and require pairing again. History and project files are kept.')}</p>
          : confirmation?.type === 'disable' ? <p>{t('关闭本机所有账号和渠道的派工连接，停止相关运行。保留历史和工程文件。',
          'Disconnect workers for all local accounts and channels and stop their runs. History and project files are kept.')}</p>
          : <p>{t('旧凭据失效，相关运行会停止。历史保留。', 'Old credentials will stop working. Affected runs will stop. History is retained.')}</p>}
        <div className="remote-form-actions"><button disabled={busy} ref={cancel} onClick={close}>{t('取消', 'Cancel')}</button>
          <button disabled={busy || !confirmation || confirmation.type === 'grant' && (!directory || directory.state !== 'pending'
            || directory.check !== confirmation.check || directory.mode !== confirmation.mode)} className={confirmation?.type === 'pair' || confirmation?.type === 'grant' ? 'primary' : 'remote-danger'}
            onClick={() => void act(confirmation)}><Check size={14}/>{confirmation?.type === 'pair' || confirmation?.type === 'grant' ? t('确认授权', 'Authorize')
              : confirmation?.type === 'rotate' ? t('确认轮换', 'Rotate') : confirmation?.type === 'revoke' || confirmation?.type === 'access' || confirmation?.type === 'revoke-other-bindings'
                ? t('确认撤销', 'Revoke') : t('确认关闭', 'Disable')}</button></div>
      </div></div>
    </details>
  </section>;
}
