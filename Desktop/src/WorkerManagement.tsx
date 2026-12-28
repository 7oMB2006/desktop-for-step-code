import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Boxes, Blocks, ChevronRight, Cpu, FileCheck, Gauge, Layers, Plus, ScanLine, Search, ShieldCheck, Wrench, X, type LucideIcon } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { DisclosureChevron } from './DisclosureChevron';
import { WorkerExecutionSettings } from './WorkerExecutionSettings';
import { MessagesSquare } from 'lucide-react';
import { sessionIdFromReference, sessionReference } from './session-reference';
import { RoutePicker } from './ModelRoutingSettings';
import { projectAccessFor, workerBuiltins, workerPermissionNames, workerProjectLimit, type ExecutionSettings, type WorkerAction, type WorkerManagementState, type WorkerTemplate } from './worker-management';
import './worker-management.css';

type Client = WorkerManagementState['clients'][number];
type Props = {
  state: WorkerManagementState; zh: boolean; locked: boolean; error: string;
  act(action: WorkerAction): Promise<boolean | undefined>; clear(): void;
};
const toggle = <T,>(list: T[], key: T) => list.includes(key) ? list.filter(k => k !== key) : [...list, key];
const translate = (zh: boolean) => (cn: string, en: string) => zh ? cn : en;
const catalog = (t: ReturnType<typeof translate>) => [
  { id: 'default', icon: Blocks, name: t('通用', 'Default'), text: t('读取项目文件并整理结果。', 'Read project files and report findings.') },
  { id: 'explorer', icon: Search, name: t('探索', 'Explorer'), text: t('搜索代码，梳理调用关系和依赖。', 'Search code and trace dependencies.') },
  { id: 'reviewer', icon: FileCheck, name: t('审查', 'Reviewer'), text: t('检查改动风险，列出证据和测试缺口。', 'Review risks, evidence and missing tests.') },
  { id: 'validator', icon: ScanLine, name: t('验证', 'Validator'), text: t('检查语法，在隔离区运行受支持的用例。', 'Check syntax and run supported cases in isolation.') },
  { id: 'repair', icon: Wrench, name: t('代码修复', 'Repair'), text: t('按项目权限提出补丁，通过审批后写入。', 'Propose patches in authorized projects, subject to review policy.') },
];
function Row({ icon: Icon, name, value, open, disabled }: {
  icon: LucideIcon; name: string; value: string; open(): void; disabled: boolean;
}) {
  return <button type="button" className="worker-access-row" disabled={disabled} onClick={open}>
    <Icon size={16}/><span>{name}</span><bdi>{value}</bdi><ChevronRight size={14}/>
  </button>;
}
function Editor({ title, subtitle, children, close, save, reject, disabled, locked, zh, error }: {
  title: string; subtitle: string; children: ReactNode; close(): void; save?(): void; reject?(): void;
  disabled?: boolean; locked: boolean; zh: boolean; error: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className="small-dialog worker-connection-dialog worker-access-dialog" aria-label={title}
    onCancel={e => { e.preventDefault(); if (!locked) close(); }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" disabled={locked}
      aria-label={zh ? '关闭' : 'Close'} onClick={close}><X size={16}/></button></header>
    <small>{subtitle}</small>
    <fieldset disabled={locked}>{children}</fieldset>
    {error && <p role="alert" className="remote-stage-error">{error}</p>}
    <div className="button-row">
      {reject && <button disabled={locked} onClick={reject}>{zh ? '拒绝' : 'Reject'}</button>}
      <button disabled={locked} onClick={close}>{save ? zh ? '取消' : 'Cancel' : zh ? '关闭' : 'Close'}</button>
      {save && <button className="primary" disabled={locked || disabled} onClick={save}>
        {reject ? zh ? '批准只读模板' : 'Approve read-only profile' : zh ? '保存' : 'Save'}</button>}
    </div>
  </dialog>;
}
export function Switch({ label, active, change, disabled }: { label: string; active: boolean; change(): void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={active} disabled={disabled}
    className={`cap-switch${active ? ' on' : ''}`} onClick={change}><span/></button>;
}

export type ProjectScopeMode = 'manual' | 'current' | 'trusted';
export function ProjectScopeTabs({ zh, value, change, descriptions }: {
  zh: boolean; value: ProjectScopeMode; change(mode: ProjectScopeMode): void;
  descriptions?: Record<ProjectScopeMode, string>;
}) {
  const t = translate(zh);
  return <div className="workbench-segmented worker-scope-tabs" role="group" aria-label={t('项目范围', 'Project scope')}>
    {([['manual', t('指定项目', 'Selected')], ['current', t('全部现有项目', 'All current')], ['trusted', t('完全信任', 'Full trust')]] as const)
      .map(([mode, label]) => <button type="button" key={mode} aria-pressed={value === mode}
        aria-label={label} aria-description={descriptions?.[mode]} onClick={() => change(mode)}>
        <span>{label}</span>{descriptions && <small>{descriptions[mode]}</small>}
      </button>)}
  </div>;
}

type ModelGrant = { model: string; preferred?: string; routes: string[] };
export function WorkerModelAccess({ zh, available = [], value, change, manage }: {
  zh: boolean; available?: WorkerManagementState['routes']; value: ModelGrant;
  change(next: ModelGrant): void; manage?: () => void;
}) {
  const t = translate(zh);
  const { model, preferred, routes } = value;
  const choices = { 'step-5': 'Step 5', 'step-3.7-flash': 'Step 3.7 Flash' };
  const resources = available.map(r => ({ ref: r.id, provider: r.id, providerName: r.provider,
    name: r.model, model: r.model, billing: 'custom' as const }));
  const alternatives = available.filter(r => r.id !== preferred);
  const selected = routes.filter(id => id !== preferred);
  const missing = selected.filter(id => !available.some(r => r.id === id));
  const all = alternatives.every(r => selected.includes(r.id));
  const defaultLabel = t('默认派工模型', 'Default worker model');
  return <div className="worker-model-access">
    <div className="worker-access-line"><strong>{defaultLabel}</strong>
      <RoutePicker language={zh ? 'zh' : 'en'} label={defaultLabel} value={preferred ?? model}
        choices={choices} resources={resources} onChange={id => {
          if (id === 'step-5' || id === 'step-3.7-flash') change({ model: id, preferred: undefined, routes: selected });
          else change({ model, preferred: id, routes: [...new Set([...selected, id])] });
        }}/></div>
    <div className="worker-bulk"><strong>{t('允许切换的备选模型', 'Allowed alternatives')}</strong>
      {!!alternatives.length && <button className="remote-text-action" type="button"
        onClick={() => change({ ...value, routes: [...preferred ? [preferred] : [], ...all ? [] : alternatives.map(r => r.id)] })}>
        {all ? t('清空', 'Clear') : t('全选', 'Select all')}</button>}</div>
    <div className="worker-model-options">
      {alternatives.map(r => <div className="worker-access-line" key={r.id}>
        <div>{r.model}<small>{r.provider}</small></div>
        <Switch label={`${r.model} · ${r.provider}`} active={routes.includes(r.id)}
          change={() => change({ ...value, routes: toggle(routes, r.id) })}/></div>)}
      {missing.map(id => <div key={id} className="worker-access-line">
        <span>{t('模型已失效', 'Unavailable')} · {id.slice(0, 8)}</span>
        <button type="button" className="remote-text-action" onClick={() => change({ ...value, routes: toggle(routes, id) })}>{t('移除', 'Remove')}</button></div>)}
      {!alternatives.length && !missing.length && <small>{t('暂无其他池内模型', 'No other models in the pool')}</small>}
    </div>
    <div className="worker-model-footer"><small>{t(`已授权 ${routes.length + Number(!preferred)} 个模型，含默认模型`, `${routes.length + Number(!preferred)} authorized, including default`)}</small>
      {manage && <button type="button" className="remote-text-action" onClick={manage}>{t('管理模型池', 'Manage pool')}<ArrowUpRight size={14}/></button>}</div>
  </div>;
}

type TemplateDraft = { name: string; instructions: string; original?: WorkerTemplate; builtin?: boolean; proposal?: { id: string; client: Client } };
export function WorkerLibrary({ state, zh, locked, error, act, clear }: Props) {
  const t = translate(zh);
  const [edit, set] = useState<TemplateDraft>();
  const open = (value?: TemplateDraft) => { clear(); set(value); };
  const pending = state.clients.flatMap(client => client.proposals.filter(p => p.state === 'pending').map(p => ({ client, p })));
  const submit = async (approve: boolean) => {
    if (!edit || !state.binding) return;
    const { proposal, original, name, instructions } = edit;
    if (await act(proposal ? { type: 'profile', id: proposal.client.id, proposal: proposal.id, approve }
      : { type: 'template', binding: state.binding, name: name.trim(), instructions: instructions.trim(),
        ...(original && { id: original.id, revision: original.revision, affected: original.affected }) })) open();
  };
  const affected = edit?.original?.affected.map(a => state.clients.find(c => c.id === a.id)?.name ?? a.id) ?? [];
  return <section className="worker-library">
    {!!pending.length && <><h3>{t('待审核', 'Pending review')}</h3>
      {pending.map(({ client, p }) => <Row key={p.id} icon={FileCheck} name={p.name} disabled={locked}
        value={`${client.name} · ${t('只读提案', 'Read-only proposal')}`}
        open={() => open({ ...p, proposal: { id: p.id, client } })}/>)}</>}
    <div className="remote-section-heading"><h3>{t('自定义模板', 'Custom templates')}</h3>
      <button disabled={locked || !state.binding} onClick={() => open({ name: '', instructions: '' })}>
        <Plus size={14}/>{t('新建模板', 'New template')}</button></div>
    {!state.templates?.length && <small>{t('暂无自定义模板', 'No custom templates')}</small>}
    {state.templates?.map(item => <Row key={item.id} icon={Layers} name={item.name} disabled={locked}
      value={t(`${item.affected.length} 个连接`, `${item.affected.length} connections`)} open={() => open({ ...item, original: item })}/>)}
    <h3>{t('内置模板', 'Built-in templates')}</h3>
    {catalog(t).map(item => <Row key={item.id} icon={item.icon} name={item.name} value={item.text} disabled={locked}
      open={() => open({ name: item.name, instructions: item.text, builtin: true })}/>)}
    {edit && <Editor zh={zh} locked={locked} error={error} close={() => open()}
      title={edit.builtin || edit.proposal ? edit.name : edit.original ? t('编辑模板', 'Edit template') : t('新建模板', 'New template')}
      subtitle={edit.proposal ? `${edit.proposal.client.name} · ${t('仅限此连接，只读', 'Read-only for this connection')}`
        : edit.builtin ? t('内置模板', 'Built-in template') : t('只读 · 列出目录、读取文件', 'Read only · List and read files')}
      disabled={!edit.name.trim() || !edit.instructions.trim()} save={edit.builtin ? undefined : () => void submit(true)}
      reject={edit.proposal ? () => void submit(false) : undefined}>
      {edit.builtin || edit.proposal ? <p className="worker-answer">{edit.instructions}</p> : <>
        <label>{t('模板名称', 'Template name')}<input maxLength={48} value={edit.name} onChange={e => set({ ...edit, name: e.target.value })}/></label>
        <label>{t('工作指令', 'Instructions')}<textarea rows={6} maxLength={1500} value={edit.instructions}
          onChange={e => set({ ...edit, instructions: e.target.value })}/></label>
        {!!affected.length && <p>{t('保存变更将停止以下连接的旧任务：', 'Changes stop previous tasks for: ')}{affected.join(' / ')}</p>}
      </>}
    </Editor>}
  </section>;
}

export function templateSelection(selected: string[], state: WorkerManagementState) {
  return selected.length ? { customTemplates: selected, templateRevisions: Object.fromEntries(
    (state.templates ?? []).filter(item => selected.includes(item.id)).map(item => [item.id, item.revision])) } : {};
}
function draft(client: Client) {
  const grant = client.existing;
  const fixed = client.projects.filter(p => !p.created);
  // Legacy repair grants still allow read-only direct tasks. No single new policy is equivalent.
  const mixed = !client.execution && fixed.some(p => p.repairs || p.isolated !== fixed[0].isolated);
  const access = client.trustedAccess ?? (fixed.length && fixed.every(p => p.repairs) ? 'repair'
    : fixed.length && fixed.every(p => p.isolated) ? 'isolated' : 'read');
  const execution: ExecutionSettings = client.execution ?? {
    workspace: access === 'repair' ? 'isolated' : access === 'isolated' ? 'caller' : 'direct',
    readOnly: access !== 'repair', createProjects: !!client.createProjects,
    preset: client.policy?.preset ?? 'ask', reviewer: client.policy?.reviewer ?? 'local',
  };
  return {
    mode: client.trustedAccess ? 'trusted' as const : 'manual' as 'manual' | 'current' | 'trusted',
    execution, mixed,
    follow: !!client.follow,
    scope: !grant ? 'off' : grant.sessions.length ? 'selected' : 'all',
    links: grant?.sessions.map(sessionReference).join('\n') ?? '',
    sessionProjects: grant?.projects ?? client.projects.filter(p => !p.created).map(p => p.id),
    send: grant?.send ?? true, results: grant?.results ?? true, history: grant?.history ?? false,
    control: grant?.control ?? false, native: grant?.native ?? false, attachments: !!grant?.attachments,
    model: client.model, preferred: client.poolDefault, routes: client.routeIds ?? client.routes?.map(r => r.id) ?? [],
    builtins: client.builtins ?? [...workerBuiltins], custom: client.customTemplates ?? [], disabled: client.disabledProposals ?? [],
    daily: String(client.dailyLimit ?? ''), total: String(client.requestLimit ?? ''),
    projects: client.projects.filter(p => !p.created).map(p => ({ path: p.path, alias: p.alias ?? '', isolated: p.isolated, repairs: !!p.repairs })),
  };
}
export function WorkerGrants({ client, state, zh, locked, error, act, clear, manageModels }: Props & { client: Client; manageModels?: () => void }) {
  const t = translate(zh);
  const [edit, set] = useState<{ section: number; data: ReturnType<typeof draft>; snapshot: WorkerManagementState }>();
  const close = () => { clear(); set(undefined); };
  const models = (state.routes ?? []).map(r => ({ ref: r.id, provider: r.id, providerName: r.provider,
    name: r.model, model: r.model, billing: 'custom' as const }));
  const label = (id: string) => {
    const m = models.find(r => r.ref === id);
    return m ? `${m.name} · ${m.providerName}` : `${t('不可用', 'Unavailable')} · ${id.slice(0, 8)}`;
  };
  const builtins = catalog(t);
  const current = draft(client);
  const approved = client.proposals.filter(p => p.state === 'approved');
  const names = [...builtins.filter(b => current.builtins.some(id => id === b.id)),
    ...state.templates?.filter(p => current.custom.includes(p.id)) ?? [], ...approved.filter(p => !current.disabled.includes(p.id))];
  const canRepair = client.projects.some(p => p.repairs || p.directRepairs);
  if (canRepair) names.push(builtins[4]);
  const count = models.filter(m => current.routes.includes(m.ref)).length + Number(!current.preferred);
  const totals = [current.daily && t(`${current.daily} 次 / 24 小时`, `${current.daily} / 24h`),
    current.total && t(`累计 ${current.total} 次`, `${current.total} lifetime`)].filter(Boolean);
  const rows: [LucideIcon, string, string][] = [
    [Cpu, t('默认派工模型', 'Default worker model'), current.preferred ? label(current.preferred) : current.model === 'step-5' ? 'Step 5' : 'Step 3.7 Flash'],
    [Boxes, t('可用模型', 'Available models'), t(`${count} 个`, `${count} models`)],
    [Layers, t('Worker 模板', 'Worker templates'), names.map(p => p.name).join(' / ') || t('未授权', 'None')],
    [ShieldCheck, t('项目权限', 'Project access'), t(`${client.projects.length} 个项目 · 分别设置`, `${client.projects.length} projects · Per-project`)],
    [Gauge, t('资源额度', 'Request limits'), totals.join(' · ') || t('常规配额', 'Standard quotas')],
    [MessagesSquare, t('已有会话', 'Existing sessions'), !client.existing ? t('未授权', 'Off')
      : client.follow ? t('跟随全部项目', 'All current and future projects') : current.scope === 'selected' ? t(`指定 ${client.existing.sessions.length} 个会话`, `${client.existing.sessions.length} sessions`)
        : t(`${current.sessionProjects.length} 个项目内全部会话`, `All in ${current.sessionProjects.length} projects`)],
  ];
  if (!current.mixed) {
    const v = current.execution;
    rows[3][2] = [client.trustedAccess ? t('完全信任', 'Full trust') : t(`${current.projects.length} 个项目`, `${current.projects.length} projects`),
      v.workspace === 'caller' ? t(`由 ${client.name} 决定`, `Let ${client.name} choose`) : v.workspace === 'direct' ? t('原项目', 'Original project') : t('独立工作树', 'Separate worktree'),
      v.readOnly ? t('只读探索', 'Read only') : workerPermissionNames[v.preset][zh ? 0 : 1]].join(' · ');
  }
  const d = edit?.data ?? current;
  const patch = (fields: Partial<typeof d>) => {
    if (error) clear();
    if (edit) set({ ...edit, data: { ...d, ...fields } });
  };
  const missing = d.routes.filter(id => !models.some(m => m.ref === id));
  const paths = [...new Set([...d.projects.map(p => p.path), ...state.projects])];
  const aliases = [...d.projects.map(p => p.alias), ...client.projects.filter(p => p.created).map(p => p.alias ?? '')];
  const fixed = client.projects.filter(p => !p.created && d.projects.some(x => x.path === p.path));
  const following = d.scope === 'all' && d.follow && !!client.trustedAccess;
  const projects = following ? fixed.map(p => p.id) : d.sessionProjects.filter(id => fixed.some(p => p.id === id));
  const bulk = edit?.section === 3 && d.mode !== 'manual';
  let sessions: string[] = [];
  if (d.scope === 'selected') {
    try { sessions = [...new Set(d.links.trim().split(/\s+/).map(sessionIdFromReference))]; }
    catch { sessions = []; }
  }
  const invalid = bulk && state.projects.length > workerProjectLimit ? t(`项目数超过上限 ${workerProjectLimit}`, `Project limit: ${workerProjectLimit}`)
    : d.scope !== 'off' && edit?.section === 5 && (!following && !projects.length || !d.send && !d.history)
    ? t('请选择项目，并开放发送或历史读取。', 'Select a project and enable sending or reading history.')
    : d.scope === 'selected' && (!sessions.length || sessions.length > 64)
      ? t('请输入 1 到 64 个会话链接或 ID。', 'Enter 1 to 64 session links or IDs.')
    : edit?.section === 3 && !bulk && (d.projects.length > workerProjectLimit || d.projects.some(p => !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(p.alias))
    || new Set(aliases.map(a => a.toLowerCase())).size !== aliases.length) ? t('项目别名需唯一，以字母开头，可用字母、数字、下划线和短横线。', 'Use unique aliases starting with a letter, with letters, digits, _ or -.')
    : !d.builtins.length && !d.custom.length && !approved.some(p => !d.disabled.includes(p.id)) && edit?.section === 2
      ? t('至少选择一个只读模板', 'Select at least one read-only template')
      : edit && edit.section < 2 && missing.length ? t('请移除失效的模型或重新选择默认模型。', 'Remove unavailable routes or choose a new default.')
      : [d.total, d.daily].some(v => v && (!/^[1-9]\d*$/u.test(v) || +v > 1000000)) ? t('请输入 1 到 1000000 的整数', 'Enter an integer from 1 to 1000000') : '';
  const submit = async () => {
    if (!edit?.snapshot.binding || edit.snapshot.binding !== state.binding || invalid) return;
    const original = edit.snapshot.clients?.find(c => c.id === client.id) ?? client;
    const ref = { binding: state.binding, id: original.id, revision: original.revision,
      authorizationRevision: original.authorizationRevision ?? original.revision };
    const access = projectAccessFor(d.execution);
    if (edit.section === 3 && d.mode !== 'manual') {
      if (await act({ type: 'project-scope', ...ref, mode: d.mode, paths: edit.snapshot.projects,
        access, execution: d.execution, follow: d.follow && d.scope === 'all' })) close();
      return;
    }
    const grant = { ...ref,
      ...(d.scope !== 'off' && (projects.length > 0 || following) && { existing: { projects, sessions, send: d.send,
        ...(d.send && d.attachments && { attachments: true as const }),
        results: d.send && d.results, history: d.history, control: d.send && d.control, native: d.send && d.native } }) };
    const uniform = edit.section === 3 && !d.mixed;
    if (await act(edit.section === 5 ? { type: 'session-grant', ...grant, ...(following && { follow: true }) } : {
      type: 'authorization', ...grant, ...(edit.section === 3 && { manual: true }), model: d.model,
      ...(uniform && { execution: d.execution }), projects: uniform
        ? d.projects.map(p => ({ ...p, isolated: access !== 'read', repairs: access === 'repair' })) : d.projects,
      builtins: d.builtins, ...templateSelection(d.custom, edit.snapshot), ...(d.disabled.length && { disabledProposals: d.disabled }),
      ...(d.routes.length && { routes: d.routes }), ...(d.preferred && { poolDefault: d.preferred }),
      ...(d.daily && { dailyLimit: Number(d.daily) }), ...(d.total && { requestLimit: Number(d.total) }) })) close();
  };
  return <>
    {rows.map(([icon, name, value], section) => <Row key={name} icon={icon} name={name} value={value}
      disabled={locked || !state.binding} open={() => { clear(); set({ section, data: current, snapshot: state }); }}/>)}
    {edit && <Editor title={edit.section < 2 ? t('模型授权', 'Model access') : rows[edit.section][1]} subtitle={client.name}
      close={close} save={() => void submit()} disabled={!!invalid} locked={locked} zh={zh} error={error}>
      {edit.section < 2 && <WorkerModelAccess zh={zh} value={d} available={state.routes} change={patch}
        manage={manageModels && (() => { close(); manageModels(); })}/>}
      {edit.section === 2 && <>
        {workerBuiltins.map((id, i) => <div className="worker-access-line" key={id}>
          <div>{builtins[i].name}<small>{builtins[i].text}</small></div>
          <Switch label={builtins[i].name} active={d.builtins.includes(id)} change={() => patch({ builtins: toggle(d.builtins, id) })}/></div>)}
        <div className="worker-access-line"><div>{builtins[4].name}<small>{builtins[4].text}</small></div>
          <Switch disabled label={builtins[4].name} active={canRepair} change={() => {}}/></div>
        {state.templates?.map(item => <div className="worker-access-line" key={item.id}>
          <div>{item.name}<small>{item.instructions}</small></div>
          <Switch label={item.name} active={d.custom.includes(item.id)} disabled={d.custom.length >= 16 && !d.custom.includes(item.id)}
            change={() => patch({ custom: toggle(d.custom, item.id) })}/></div>)}
        {approved.map(p => <div className="worker-access-line" key={p.id}>
          <div>{p.name} · {client.name}<small>{p.instructions}</small></div>
          <Switch label={p.name} active={!d.disabled.includes(p.id)} change={() => patch({ disabled: toggle(d.disabled, p.id) })}/></div>)}
      </>}
      {edit.section === 3 && <>
        <ProjectScopeTabs zh={zh} value={d.mode} change={mode => patch({ mode })}/>
        {bulk ? <>
          <div className="worker-trust-summary">
            <ShieldCheck size={18}/><div><strong>{d.mode === 'trusted' ? t('当前和未来的本机项目', 'Current and future local projects')
              : t('仅授权当前项目', 'Current projects only')}</strong>
            <small>{d.mode === 'trusted' ? !d.execution.readOnly && d.execution.workspace !== 'isolated'
              ? t('新项目和同路径重建的项目也允许直接修改原文件。移除即撤权。', 'New projects and folders rebuilt at the same path also allow direct edits. Removal revokes access.')
              : t('新项目自动加入，移除即撤权。同路径重建后自动恢复授权。', 'New projects join automatically. Removal revokes access. Rebuilt folders regain access at the same path.')
              : t('按当前清单授权，新增或重建的目录需重新确认。', 'New or rebuilt folders require another grant.')}</small></div>
          </div>
          <details className="worker-project-list"><summary><DisclosureChevron/>{t(`项目清单 · ${state.projects.length}`, `Projects · ${state.projects.length}`)}</summary>
            {state.projects.map(path => <bdi key={path}>{path}</bdi>)}</details>
        </> : null}
        {!bulk && current.mixed && <div className="worker-access-line"><strong>{t('统一设置', 'Use one policy')}</strong>
          <Switch label={t('统一设置', 'Use one policy')} active={!d.mixed} change={() => patch({ mixed: !d.mixed })}/></div>}
        {(bulk || !d.mixed) && <WorkerExecutionSettings value={d.execution} change={execution => patch({ execution })} caller={client.name} zh={zh} locked={locked}/>}
        {bulk ? <>
          {d.scope === 'all' ? <div className="worker-scope-note"><div className="worker-access-line"><strong>{t('已有会话同步授权', 'Include existing sessions')}</strong>
            <Switch label={t('已有会话同步授权', 'Include existing sessions')} active={d.follow} change={() => patch({ follow: !d.follow })}/></div>
          <small>{d.follow && client.existing ? [client.existing.send && t('发送消息', 'Send'), client.existing.results && t('查看回复', 'Results'),
            client.existing.attachments && t('附件', 'Attachments'),
            client.existing.history && t('读取历史', 'History'), client.existing.control && t('停止与切换模型', 'Stop and switch models'),
            client.existing.native && t('沿用会话权限，包括完全访问', 'Session permissions including full access')].filter(Boolean).join(' · ')
            : t('仅保留原来已授权的会话。', 'Keep previously authorized sessions only.')}</small></div>
            : <div className="worker-access-line">{t('已有会话', 'Existing sessions')}<small>{rows[5][2]}</small></div>}
        </> : null}
        {!bulk && paths.map((path, i) => {
          const p = d.projects.find(item => item.path === path);
          const update = (fields: Partial<typeof d.projects[number]>) => patch({ projects: d.projects.map(x => x === p ? { ...x, ...fields } : x) });
          return <div key={path} className="worker-access-project">
            <div className="worker-access-line"><bdi>{path}</bdi>
              <Switch label={path} active={!!p} change={() => {
                let n = i + 1;
                while (aliases.some(a => a.toLowerCase() === `project-${n}`)) n++;
                patch({ projects: p ? d.projects.filter(x => x !== p) : [...d.projects, { path, alias: `project-${n}`, isolated: false, repairs: false }] });
              }}/></div>
            {p && <div className="worker-access-line">
              <input aria-label={t('项目别名', 'Project alias')} value={p.alias} maxLength={64} onChange={e => update({ alias: e.target.value })}/>
              {d.mixed && <DisclosureSelect aria-label={t('项目权限', 'Project access')} value={p.repairs ? 'repair' : p.isolated ? 'isolated' : 'read'}
                onChange={e => update({ isolated: e.target.value !== 'read', repairs: e.target.value === 'repair' })}>
                <option value="read">{t('只读', 'Read only')}</option><option value="isolated">{t('隔离接手', 'Isolated takeover')}</option>
                <option value="repair">{t('隔离修复', 'Isolated repair')}</option>
              </DisclosureSelect>}</div>}
          </div>;
        })}
        {client.projects.filter(p => p.created).map(p => <p key={p.id}>{p.path} · {t('专属项目，保留', 'Dedicated project, retained')}</p>)}
        {!bulk && d.mixed && d.projects.some(p => p.repairs) && <p>{t('隔离修复审批', 'Repair approval')} · {workerPermissionNames[client.policy?.preset ?? 'ask'][zh ? 0 : 1]} · {client.policy?.reviewer === 'caller' ? client.name : t('本机', 'Local')}</p>}
      </>}
      {edit.section === 4 && (['daily', 'total'] as const).map(k => <label key={k}>
        {k === 'daily' ? t('滚动 24 小时请求上限', 'Rolling 24h limit') : t('累计模型请求上限', 'Lifetime request limit')}
        <input type="number" min={1} max={1000000} step={1} placeholder={t('常规配额', 'Standard quotas')}
          value={d[k]} onChange={e => patch({ [k]: e.target.value })}/></label>)}
      {edit.section === 5 && <>
        <label>{t('普通会话范围', 'Session scope')}
          <DisclosureSelect value={d.scope} onChange={e => patch({ scope: e.target.value })}>
            <option value="off">{t('不开放', 'Off')}</option>
            <option value="selected">{t('指定会话', 'Specific sessions')}</option>
            <option value="all">{t('所选项目内的所有会话', 'All sessions in selected projects')}</option>
          </DisclosureSelect>
        </label>
        {d.scope !== 'off' && <>
          {d.scope === 'selected' && <label>{t('会话链接或 ID，每行一个', 'Session link or ID, one per line')}
            <textarea rows={3} value={d.links} onChange={e => patch({ links: e.target.value })}/></label>}
          <h3>{t('项目范围', 'Projects')}</h3>
          {client.trustedAccess && d.scope === 'all' && <div className="worker-access-line">{t('跟随当前和未来的项目', 'Include current and future projects')}
            <Switch label={t('跟随当前和未来的项目', 'Include current and future projects')} active={d.follow} change={() => patch({ follow: !d.follow })}/></div>}
          {!following && !fixed.length && <small>{t('请先在项目权限中添加项目。', 'Add a project under Project access first.')}</small>}
          {!following && fixed.map(p => <div key={p.id} className="worker-access-line"><bdi>{p.path}</bdi>
            <Switch label={p.path} active={projects.includes(p.id)} change={() => patch({ sessionProjects: toggle(projects, p.id) })}/>
          </div>)}
          <div className="worker-bulk"><h3>{t('允许的操作', 'Permissions')}</h3>
            <button type="button" className="remote-text-action" onClick={() => patch({
              send: true, history: true, results: true, control: true, native: true, attachments: true,
            })}>{t('全部允许', 'Allow all')}</button></div>
          {([['send', t('发送消息', 'Send messages')], ['results', t('查看自己的本轮回复', 'Read own replies')],
            ['attachments', d.results ? t('发送附件、取回本轮产物', 'Send attachments and retrieve own outputs') : t('发送附件', 'Send attachments')],
            ['history', t('读取最近的对话', 'Read recent history')], ['control', t('停止自己的轮次、切换会话模型和思考强度', 'Stop own turn and change model or effort')],
            ['native', t('沿用会话权限，包括完全访问', 'Use session permissions, including full access')]] as const).map(([key, name]) => {
              const disabled = !d.send && key !== 'send' && key !== 'history';
              return <div key={key} className="worker-access-line"><bdi>{name}</bdi>
                <Switch label={name} active={!disabled && d[key]} disabled={disabled} change={() => patch({ [key]: !d[key] })}/></div>;
            })}
          {d.send && <p>{t('原会话会使用已有上下文、工具和账户额度，不受独立 Worker 的只读限制和配额约束。即使不开放历史，回复也可能包含之前的内容。',
            'Uses native context, tools and billing, outside worker read-only limits and quotas. Replies may reveal prior context even with history off.')}</p>}
          {d.send && !d.native && <small>{t('仅能向「请求审批」会话发送消息。', 'Sending requires Ask mode.')}</small>}
        </>}
      </>}
      {invalid && <p role="alert">{invalid}</p>}
      <p>{t('变更授权会停止此连接的运行任务，无需重新配对。', 'Changes stop active work on this connection. No re-pairing required.')}</p>
    </Editor>}
  </>;
}
