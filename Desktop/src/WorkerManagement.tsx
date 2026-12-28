import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Boxes, Blocks, ChevronRight, Cpu, FileCheck, Gauge, Layers, Plus, ScanLine, Search, ShieldCheck, Wrench, X, type LucideIcon } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { RoutePicker } from './ModelRoutingSettings';
import { workerBuiltins, workerPermissionNames, workerProjectLimit, type WorkerAction, type WorkerManagementState, type WorkerTemplate } from './worker-management';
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
  { id: 'repair', icon: Wrench, name: t('隔离修复', 'Repair'), text: t('仅限授权隔离修复的项目。', 'Requires isolated repair access to the project.') },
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
function Switch({ label, active, change, disabled }: { label: string; active: boolean; change(): void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={active} disabled={disabled}
    className={`cap-switch${active ? ' on' : ''}`} onClick={change}><span/></button>;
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
  return {
    model: client.model, preferred: client.poolDefault, routes: client.routeIds ?? client.routes?.map(r => r.id) ?? [],
    builtins: client.builtins ?? [...workerBuiltins], custom: client.customTemplates ?? [], disabled: client.disabledProposals ?? [],
    daily: String(client.dailyLimit ?? ''), total: String(client.requestLimit ?? ''),
    projects: client.projects.filter(p => !p.created).map(p => ({ path: p.path, alias: p.alias ?? '', isolated: p.isolated, repairs: !!p.repairs })),
  };
}
export function WorkerGrants({ client, state, zh, locked, error, act, clear }: Props & { client: Client }) {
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
  if (client.projects.some(p => p.repairs)) names.push(builtins[4]);
  const count = models.filter(m => current.routes.includes(m.ref)).length + Number(!current.preferred);
  const totals = [current.daily && t(`${current.daily} 次 / 24 小时`, `${current.daily} / 24h`),
    current.total && t(`累计 ${current.total} 次`, `${current.total} lifetime`)].filter(Boolean);
  const rows: [LucideIcon, string, string][] = [
    [Cpu, t('默认派工模型', 'Default worker model'), current.preferred ? label(current.preferred) : current.model === 'step-5' ? 'Step 5' : 'Step 3.7 Flash'],
    [Boxes, t('可用模型', 'Available models'), t(`${count} 个`, `${count} models`)],
    [Layers, t('Worker 模板', 'Worker templates'), names.map(p => p.name).join(' / ') || t('未授权', 'None')],
    [ShieldCheck, t('项目权限', 'Project access'), t(`${client.projects.length} 个项目`, `${client.projects.length} projects`)
      + (client.projects.some(p => p.repairs) ? t(' · 隔离修复', ' · Repair') : client.projects.some(p => p.isolated)
        ? t(' · 隔离接手', ' · Isolated takeover') : client.projects.length ? t(' · 只读', ' · Read only') : '')],
    [Gauge, t('资源额度', 'Request limits'), totals.join(' · ') || t('常规配额', 'Standard quotas')],
  ];
  const d = edit?.data ?? current;
  const patch = (fields: Partial<typeof d>) => edit && set({ ...edit, data: { ...d, ...fields } });
  const alternatives = models.filter(m => m.ref !== d.preferred);
  const all = alternatives.every(m => d.routes.includes(m.ref));
  const missing = d.routes.filter(id => !models.some(m => m.ref === id));
  const paths = [...new Set([...d.projects.map(p => p.path), ...state.projects])];
  const aliases = [...d.projects.map(p => p.alias), ...client.projects.filter(p => p.created).map(p => p.alias ?? '')];
  const invalid = edit?.section === 3 && (d.projects.length > workerProjectLimit || d.projects.some(p => !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(p.alias))
    || new Set(aliases.map(a => a.toLowerCase())).size !== aliases.length) ? t('项目别名需唯一，以字母开头，可用字母、数字、下划线和短横线。', 'Use unique aliases starting with a letter, with letters, digits, _ or -.')
    : !d.builtins.length && !d.custom.length && !approved.some(p => !d.disabled.includes(p.id)) && edit?.section === 2
      ? t('至少选择一个只读模板', 'Select at least one read-only template')
      : edit && edit.section < 2 && missing.length ? t('请移除失效的模型或重新选择默认模型。', 'Remove unavailable routes or choose a new default.')
      : [d.total, d.daily].some(v => v && (!/^[1-9]\d*$/u.test(v) || +v > 1000000)) ? t('请输入 1 到 1000000 的整数', 'Enter an integer from 1 to 1000000') : '';
  const submit = async () => {
    if (!edit?.snapshot.binding || edit.snapshot.binding !== state.binding || invalid) return;
    if (await act({ type: 'authorization', binding: state.binding, id: client.id, revision: client.revision,
      authorizationRevision: client.authorizationRevision ?? client.revision, model: d.model, projects: d.projects,
      builtins: d.builtins, ...templateSelection(d.custom, edit.snapshot), ...(d.disabled.length && { disabledProposals: d.disabled }),
      ...(d.routes.length && { routes: d.routes }), ...(d.preferred && { poolDefault: d.preferred }),
      ...(d.daily && { dailyLimit: Number(d.daily) }), ...(d.total && { requestLimit: Number(d.total) }) })) close();
  };
  return <>
    {rows.map(([icon, name, value], section) => <Row key={name} icon={icon} name={name} value={value}
      disabled={locked || !state.binding} open={() => { clear(); set({ section, data: current, snapshot: state }); }}/>)}
    {edit && <Editor title={edit.section < 2 ? t('模型授权', 'Model access') : rows[edit.section][1]} subtitle={client.name}
      close={close} save={() => void submit()} disabled={!!invalid} locked={locked} zh={zh} error={error}>
      {edit.section < 2 && <>
        <div className="worker-access-line"><strong>{rows[0][1]}</strong>
          <RoutePicker language={zh ? 'zh' : 'en'} label={rows[0][1]} value={d.preferred ?? d.model}
            choices={{ 'step-5': 'Step 5', 'step-3.7-flash': 'Step 3.7 Flash' }} resources={models} onChange={id => {
              if (id === 'step-5' || id === 'step-3.7-flash') patch({ model: id, preferred: undefined, routes: [] });
              else patch({ preferred: id, routes: [...new Set([...d.routes.filter(r => r !== d.preferred), id])] });
            }}/></div>
        <small>{d.preferred ? models.find(m => m.ref === d.preferred)?.providerName ?? label(d.preferred)
          : t('内置模型 · 选择池内模型后可授权备选', 'Built-in model · Select a pool model to grant alternatives')}</small>
        {(!!d.preferred || !!d.routes.length) && <>
          <div className="worker-bulk"><h3>{t(`允许 ${client.name} 切换至`, `Allow ${client.name} to switch to`)}</h3>
            {!!alternatives.length && <button className="remote-text-action" type="button"
              onClick={() => patch({ routes: [...d.preferred ? [d.preferred] : [], ...all ? [] : alternatives.map(m => m.ref)] })}>
              {all ? t('清空', 'Clear') : t('全选', 'Select all')}</button>}</div>
          {[...alternatives.map(m => m.ref), ...missing.filter(id => id !== d.preferred)].map(id => {
            const m = models.find(r => r.ref === id);
            return <div className="worker-access-line" key={id}><div>{m?.name ?? label(id)}<small>{m?.providerName}</small></div>
              <Switch label={label(id)} active={d.routes.includes(id)} change={() => patch({ routes: toggle(d.routes, id) })}/></div>;
          })}
        </>}
      </>}
      {edit.section === 2 && <>
        {workerBuiltins.map((id, i) => <div className="worker-access-line" key={id}>
          <div>{builtins[i].name}<small>{builtins[i].text}</small></div>
          <Switch label={builtins[i].name} active={d.builtins.includes(id)} change={() => patch({ builtins: toggle(d.builtins, id) })}/></div>)}
        <div className="worker-access-line"><div>{builtins[4].name}<small>{builtins[4].text}</small></div>
          <Switch disabled label={builtins[4].name} active={client.projects.some(p => !!p.repairs)} change={() => {}}/></div>
        {state.templates?.map(item => <div className="worker-access-line" key={item.id}>
          <div>{item.name}<small>{item.instructions}</small></div>
          <Switch label={item.name} active={d.custom.includes(item.id)} disabled={d.custom.length >= 16 && !d.custom.includes(item.id)}
            change={() => patch({ custom: toggle(d.custom, item.id) })}/></div>)}
        {approved.map(p => <div className="worker-access-line" key={p.id}>
          <div>{p.name} · {client.name}<small>{p.instructions}</small></div>
          <Switch label={p.name} active={!d.disabled.includes(p.id)} change={() => patch({ disabled: toggle(d.disabled, p.id) })}/></div>)}
      </>}
      {edit.section === 3 && <>
        {paths.map((path, i) => {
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
              <DisclosureSelect aria-label={t('项目权限', 'Project access')} value={p.repairs ? 'repair' : p.isolated ? 'isolated' : 'read'}
                onChange={e => update({ isolated: e.target.value !== 'read', repairs: e.target.value === 'repair' })}>
                <option value="read">{t('只读', 'Read only')}</option><option value="isolated">{t('隔离接手', 'Isolated takeover')}</option>
                <option value="repair">{t('隔离修复', 'Isolated repair')}</option>
              </DisclosureSelect></div>}
          </div>;
        })}
        {client.projects.filter(p => p.created).map(p => <p key={p.id}>{p.path} · {t('专属项目，保留', 'Dedicated project, retained')}</p>)}
        {d.projects.some(p => p.repairs) && <p>{t('隔离修复审批', 'Repair approval')} · {workerPermissionNames[client.policy?.preset ?? 'ask'][zh ? 0 : 1]} · {client.policy?.reviewer === 'caller' ? client.name : t('本机', 'Local')}</p>}
        <small>{t('仅修改固定项目，不改变目录申请、临时空间和新建项目授权。', 'Only fixed projects change. Requests, scratch and project creation are unaffected.')}</small>
      </>}
      {edit.section === 4 && (['daily', 'total'] as const).map(k => <label key={k}>
        {k === 'daily' ? t('滚动 24 小时请求上限', 'Rolling 24h limit') : t('累计模型请求上限', 'Lifetime request limit')}
        <input type="number" min={1} max={1000000} step={1} placeholder={t('常规配额', 'Standard quotas')}
          value={d[k]} onChange={e => patch({ [k]: e.target.value })}/></label>)}
      {invalid && <p role="alert">{invalid}</p>}
      <p>{t('变更授权会停止此连接的运行任务。旧会话仅供查看，无需重新配对。', 'Changes stop active work on this connection. Previous sessions become read-only. No re-pairing required.')}</p>
    </Editor>}
  </>;
}
