import { useRef, useState } from 'react';
import { Globe, KeyRound, Link2, Plus, RotateCw, ShieldCheck, Terminal, Unplug, UserRoundPen } from 'lucide-react';
import type { GitHubAccess, GitHubMode } from './github-contract';
import { DisclosureChevron } from './DisclosureChevron';
import { DisclosureSelect } from './DisclosureSelect';
import type { GitHubBridge, GitHubConnection, GitHubStatus, GitHubLogin } from './github-contract';
import { gitHubError, GitHubLink, GitHubMark, githubTranslate, type GitHubLanguage } from './github-workspace-ui';
import './github-workspace.css';

export function GitHubSettings({ bridge, status, language, onChanged }: {
  bridge: GitHubBridge;
  status: GitHubStatus;
  language: GitHubLanguage;
  onChanged(): Promise<void>;
}) {
  const t = githubTranslate(language);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<GitHubMode>('development');
  const [form, setForm] = useState<'add' | GitHubConnection | undefined>();
  const reconnect = form && form !== 'add' ? form : undefined;
  const [report, setReport] = useState<{ revision: string; access: GitHubAccess }>();
  const modes = { read: t('只读', 'Read only'), development: t('日常开发', 'Development'), custom: t('自定义', 'Custom') };
  const [method, setMethod] = useState<'pat' | GitHubLogin['method']>('browser');
  const [login, setLogin] = useState('');
  const builtInId = import.meta.env.VITE_DFSC_GITHUB_CLIENT_ID?.trim() ?? 'Ov23liO9XldhmNgGJCgV';
  const [clientId, setClientId] = useState(builtInId);
  const openForm = (target?: 'add' | GitHubConnection) => {
    setForm(target); setMethod('browser'); setLogin(''); setLabel(''); setClientId(builtInId);
    setMode(target && target !== 'add' ? target.mode ?? 'custom' : 'development');
    setError(undefined); setNotice(''); setReport(undefined); setEditing(undefined);
  };
  const [editing, setEditing] = useState<string>();
  const lock = useRef(false);
  const act = async (operation: () => Promise<string | undefined | void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setNotice(''); setError(undefined);
    try {
      const next = await operation();
      if (next) setNotice(next);
      await onChanged();
    } catch (error) { setError(error); }
    finally { lock.current = false; setBusy(false); }
  };
  const connect = (connection?: GitHubConnection) => void act(async () => {
    const source: GitHubLogin | undefined = method === 'pat' ? undefined : method === 'gh'
      ? { method, login: connection?.login ?? login.trim() } : { method, clientId: clientId.trim() };
    const saved = await bridge.githubConnect(connection
      ? { id: connection.id, revision: connection.revision, source, mode } : { label: label.trim() || undefined, source, mode });
    if (!saved) return;
    openForm(); setEditing(saved.id);
    try { setReport({ revision: saved.revision, access: await bridge.githubAccess(saved) }); }
    catch { return t(`已保存 @${saved.login}，暂时无法核实权限。`, `Saved @${saved.login}. Access check unavailable.`); }
    return t(`已验证并保存 @${saved.login}。`, `Verified and saved @${saved.login}.`);
  });
  const accountDisabled = busy || !status.enabled || status.storageUnavailable;
  return <section className="github-settings" data-settings-anchor="github-accounts" aria-busy={busy}>
    <h3>{t('GitHub 账户', 'GitHub accounts')}</h3>
    <label className="settings-switch-row">
      <span>{t('启用 GitHub 工作区', 'Enable GitHub workspace')}</span>
      <input type="checkbox" role="switch" checked={status.enabled} disabled={busy} onChange={event => {
        const enabled = event.currentTarget.checked;
        void act(() => bridge.githubSetEnabled(enabled));
      }}/>
    </label>
    <p className="github-muted">{t('会话账户优先于项目默认账户，其次使用全局默认账户。只有一个连接时可自动使用。',
      'Conversation and project choices override the global default. A single connection can be used automatically.')}</p>
    {(status.connections.length > 0 || status.globalConnectionId) && <label className="github-field">
      {t('全局默认账户', 'Global default account')}
      <DisclosureSelect value={status.globalConnectionId ?? ''} disabled={accountDisabled || !!form} onChange={event => {
        const connectionId = event.currentTarget.value || null;
        void act(() => bridge.githubSelect({ scope: 'global', connectionId }));
      }}>
        <option value="">{status.connections.length === 1
          ? t(`自动使用 @${status.connections[0].login}`, `Automatically use @${status.connections[0].login}`)
          : t('未设置', 'Not set')}</option>
        {status.globalConnectionId && !status.connections.some(c => c.id === status.globalConnectionId) &&
          <option value={status.globalConnectionId} disabled>{t('默认账户已断开，请重新选择', 'Default disconnected. Select again.')}</option>}
        {status.connections.map(c => <option key={c.id} value={c.id}>{c.label ? `${c.label} · ` : ''}@{c.login} · {modes[c.mode ?? 'custom']}</option>)}
      </DisclosureSelect>
    </label>}
    {status.storageUnavailable && <p role="alert" className="github-error">{t('此设备的加密凭据存储不可用。', 'Encrypted credential storage is unavailable on this device.')}</p>}
    {status.connections.length > 0 && <ul className="github-item-list" aria-label={t('此设备上的连接', 'Connections on this device')}>
      {status.connections.map(connection => <li key={connection.id} className="github-stack">
        <div className="github-row">
          <div className="github-grow"><strong>{connection.label}</strong> <span className="github-muted">@{connection.login} · {modes[connection.mode ?? 'custom']}</span>
            <div className="github-muted">{connection.author ? `${connection.author.name} · ${connection.author.email}` : t('沿用本机 Git 署名', 'Local Git author')}</div></div>
          <button className="github-button" type="button" disabled={accountDisabled} aria-expanded={editing === connection.id}
            onClick={() => setEditing(editing === connection.id ? undefined : connection.id)}><UserRoundPen size={14}/>{t('提交署名', 'Commit author')}<DisclosureChevron/></button>
          <button className="github-button" type="button" disabled={accountDisabled} onClick={() => void act(async () => {
            setReport(undefined);
            const access = await bridge.githubAccess({ id: connection.id, revision: connection.revision });
            setReport({ revision: connection.revision, access });
          })}><ShieldCheck size={14}/>{t('检查权限', 'Check access')}</button>
          <button className="github-button" type="button" disabled={accountDisabled || !!form} onClick={() => openForm(connection)}><RotateCw size={13}/>{t('重新授权', 'Reauthorize')}</button>
          <button className="github-button" type="button" disabled={busy || !!form} onClick={() => void act(async () => {
            const removed = await bridge.githubDisconnect({ id: connection.id, revision: connection.revision });
            if (removed) return t(`已断开 @${connection.login}。可在 GitHub 设置中撤销该令牌。`,
              `Disconnected @${connection.login}. You can revoke the token in GitHub settings.`);
          })}><Unplug size={13}/>{t('断开', 'Disconnect')}</button>
        </div>
        {status.enabled && report?.revision === connection.revision && <AccessReport access={report.access} language={language}/>}
        {editing === connection.id && <form className="github-stack" onSubmit={event => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const author = { name: String(values.get('name')).trim(), email: String(values.get('email')).trim() };
          void act(async () => {
            await bridge.githubAuthor({ id: connection.id, revision: connection.revision, author });
            setEditing(undefined);
            return t('已保存工作台提交署名。', 'Workbench author saved.');
          });
        }}>
          <div className="github-pair">
            <label className="github-field">{t('提交姓名', 'Author name')}<input name="name" maxLength={100} required defaultValue={connection.author?.name ?? connection.login}/></label>
            <label className="github-field">{t('提交邮箱', 'Author email')}<input name="email" type="email" maxLength={254} required
              defaultValue={connection.author?.email ?? `${connection.accountId}+${connection.login}@users.noreply.github.com`}/></label>
          </div>
          <div className="github-row">
            <button type="submit" className="github-button is-primary" disabled={accountDisabled}>{t('保存署名', 'Save author')}</button>
            {connection.author && <button type="button" className="github-button" disabled={accountDisabled} onClick={() => void act(async () => {
              await bridge.githubAuthor({ id: connection.id, revision: connection.revision, author: null });
              setEditing(undefined);
            })}>{t('恢复本机 Git 署名', 'Use local Git author')}</button>}
          </div>
        </form>}
      </li>)}
    </ul>}
    {status.connections.length > 0 && !form ? <div className="github-row">
      <button type="button" className="github-button" disabled={accountDisabled} onClick={() => openForm('add')}><Plus size={14}/>{t('添加账户', 'Add account')}</button>
    </div> : <form className="github-stack github-section github-login" onSubmit={event => { event.preventDefault(); connect(reconnect); }}>
      <h4>{reconnect ? t(`重新授权 @${reconnect.login}`, `Reauthorize @${reconnect.login}`) : t('登录方式', 'Sign-in method')}</h4>
      <div className="workbench-segmented github-auth-method" role="group" aria-label={t('授权方式', 'Authorization method')}>
        {([['browser', t('浏览器授权 (OAuth)', 'Browser (OAuth)'), Globe], ['gh', 'GitHub CLI', Terminal], ['pat', t('细粒度令牌', 'Fine-grained token'), KeyRound]] as const).map(([id, name, Icon]) =>
          <button type="button" key={id} disabled={accountDisabled} aria-pressed={id === method} onClick={() => {
            if (id === method) return;
            setMethod(id); setMode(mode === 'read' ? 'read' : 'custom'); setError(undefined);
          }}><Icon size={14}/>{name}</button>)}
      </div>
      <h4>{method === 'browser' ? t('申请权限', 'Requested permissions') : t('工作区权限', 'Workspace access')}</h4>
      <div className="workbench-segmented github-auth-method" role="group" aria-label={t('连接权限', 'Access mode')}>
        {(method === 'browser' ? (['read','custom','development'] as const) : (['read','custom'] as const)).map(id =>
          <button type="button" key={id} disabled={accountDisabled} aria-pressed={id === mode} onClick={() => setMode(id)}>
            {id === 'custom' ? method === 'browser' ? t('仓库读写', 'Repository access') : t('沿用原权限', 'Use existing access') : modes[id]}</button>)}
      </div>
      {method === 'browser' ? <>
        <p className="github-muted">{mode === 'read' ? t('仅浏览公开仓库。工作区和 Agent 禁止写入。', 'Public repositories only. Workspace and Agent writes are blocked.')
          : mode === 'development' ? t('可建仓、推送、管理 PR 和修改工作流，含私有仓库读写。', 'Create repositories, push, manage PRs and edit workflows, including private repositories.')
          : t('可建仓、推送和管理 PR，含私有仓库读写。不申请工作流修改权限。', 'Create, push and manage PRs, including private repositories. No workflow scope requested.')}
          {' '}<code>{mode === 'read' ? 'read:user' : mode === 'development' ? 'repo + workflow' : 'repo'}</code></p>
        {!builtInId && <label className="github-field">{t('OAuth App 客户端 ID', 'OAuth App client ID')}
          <input value={clientId} maxLength={80} required disabled={accountDisabled} onChange={event => setClientId(event.target.value)}/>
          <span className="github-muted">{t('此构建未配置默认 OAuth 应用。请使用已开启设备授权的可信应用，或选择其他登录方式。', 'No default OAuth app is configured. Use a trusted app with device flow enabled or another sign-in method.')}</span>
        </label>}
      </> : <p className="github-muted">{mode === 'read' ? t('仅限制工作区和 Agent 写入，不改变原凭据。', 'Blocks workspace and Agent writes without changing the credential.')
        : t('导入不会扩大权限。', 'Importing cannot expand permissions.')}</p>}
      {!reconnect && <label className="github-field">{t('账户备注（可选）', 'Account label (optional)')}
        <input value={label} maxLength={60} disabled={accountDisabled} onChange={event => setLabel(event.target.value)}/>
      </label>}
      {method === 'pat' && <p className="github-muted">{mode === 'read' ? t('请为目标仓库配置只读令牌。', 'Use a read-only token for the target repositories.')
        : t('确认令牌覆盖新仓库。建仓需 Administration 写入，推送需 Contents 写入，修改工作流还需 Workflows 写入。',
        'Include new repositories. Creation requires Administration write, push needs Contents write, and workflow edits also need Workflows write.')}</p>}
      {method === 'gh' && !reconnect && <label className="github-field">{t('gh 已登录的 GitHub 用户名', 'GitHub username signed in to gh')}
        <input required maxLength={39} value={login} disabled={accountDisabled} onChange={event => setLogin(event.target.value)}/>
      </label>}
      <div className="github-row">
        <button type="submit" className="github-button is-primary" disabled={accountDisabled || method === 'browser' && !/^[A-Za-z0-9_]{10,80}$/.test(clientId.trim())}>
          {method === 'browser' ? <><GitHubMark/>{t('使用 GitHub 登录', 'Sign in with GitHub')}</> : <><Link2 size={15}/>{t('连接 GitHub', 'Connect GitHub')}</>}</button>
        {form && <button type="button" className="github-button" disabled={busy} onClick={() => openForm()}>{t('取消', 'Cancel')}</button>}
        {method === 'pat' && <GitHubLink url="https://github.com/settings/personal-access-tokens">{t('管理 GitHub 令牌', 'Manage GitHub tokens')}</GitHubLink>}
      </div>
    </form>}
    {notice && <p className="github-status" role="status">{notice}</p>}
    {error !== undefined && <p className="github-error" role="alert">{gitHubError(error, t)}</p>}
  </section>;
}

function AccessReport({ access, language }: { access: GitHubAccess; language: GitHubLanguage }) {
  const t = githubTranslate(language);
  const scopes = access.scopes;
  const grant = (workflow: boolean) => access.mode === 'read' ? t('宿主已禁止', 'Blocked by host')
    : !scopes ? t('待验证', 'Unverified') : workflow && !scopes.includes('workflow') ? t('缺少 workflow', 'Missing workflow')
    : scopes.includes('repo') ? t('已授权，仍受仓库规则限制', 'Granted, subject to repository rules')
    : scopes.includes('public_repo') ? t('仅公开仓库', 'Public repositories only') : t('缺少仓库授权', 'Missing repository scope');
  return <div role="status" className="github-stack github-section">
    <strong>@{access.login} · {t('身份已验证', 'Identity verified')}</strong>
    <span>{access.fineGrained ? t('细粒度令牌，GitHub 不返回完整权限清单。', 'GitHub does not report all fine-grained permissions.')
      : scopes?.join(', ') || t('未发现可核实的仓库授权', 'No verified repository grants')}</span>
    <span>{t('建仓、推送、PR、Issue、Release、Actions', 'Create, push, PRs, issues, releases, Actions')} · {grant(false)}</span>
    <span>{t('修改工作流', 'Workflow edits')} · {grant(true)}</span>
  </div>;
}
