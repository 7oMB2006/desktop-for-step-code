import { useRef, useState } from 'react';
import { Link2, RotateCw, Unplug, UserRoundPen } from 'lucide-react';
import { DisclosureChevron } from './DisclosureChevron';
import type { GitHubBridge, GitHubConnection, GitHubStatus, GitHubLogin } from './github-contract';
import { gitHubError, GitHubLink, githubTranslate, type GitHubLanguage } from './github-workspace-ui';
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
  const [method, setMethod] = useState<'pat' | GitHubLogin['method']>('pat');
  const [login, setLogin] = useState('');
  const [clientId, setClientId] = useState('');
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
      ? { id: connection.id, revision: connection.revision, source } : { label: label.trim() || undefined, source });
    if (!saved) return;
    setLabel(''); setLogin(''); setEditing(saved.id);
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
    <p className="github-muted">{t('此设备保存 GitHub API 连接。项目可设默认账户，会话可单独选择。',
      'GitHub API connections are stored on this device. Set a project default and select an override per conversation.')}</p>
    {status.storageUnavailable && <p role="alert" className="github-error">{t('此设备的加密凭据存储不可用。', 'Encrypted credential storage is unavailable on this device.')}</p>}
    <div className="workbench-segmented github-auth-method" role="group" aria-label={t('授权方式', 'Authorization method')}>
      {([['pat', t('细粒度令牌', 'Fine-grained token')], ['gh', 'GitHub CLI'], ['browser', t('浏览器', 'Browser')]] as const).map(([id, name]) =>
        <button type="button" key={id} disabled={accountDisabled} aria-pressed={id === method} onClick={() => setMethod(id)}>{name}</button>)}
    </div>
    {method === 'browser' && <label className="github-field">{t('启用设备授权的 OAuth App 客户端 ID', 'OAuth App client ID with device flow enabled')}
      <input value={clientId} maxLength={80} disabled={accountDisabled} onChange={event => setClientId(event.target.value)}/>
      <span className="github-muted">{t('请求 repo 权限，包含私有仓库读写。', 'Requests repo access, including private repository reads and writes.')}</span>
    </label>}
    {status.connections.length > 0 && <ul className="github-item-list" aria-label={t('此设备上的连接', 'Connections on this device')}>
      {status.connections.map(connection => <li key={connection.id} className="github-stack">
        <div className="github-row">
          <div className="github-grow"><strong>{connection.label}</strong> <span className="github-muted">@{connection.login}</span>
            <div className="github-muted">{connection.author ? `${connection.author.name} · ${connection.author.email}` : t('沿用本机 Git 署名', 'Local Git author')}</div></div>
          <button className="github-button" type="button" disabled={accountDisabled} aria-expanded={editing === connection.id}
            onClick={() => setEditing(editing === connection.id ? undefined : connection.id)}><UserRoundPen size={14}/>{t('提交署名', 'Commit author')}<DisclosureChevron/></button>
          <button className="github-button" type="button" disabled={accountDisabled || method === 'browser' && !clientId.trim()} onClick={() => connect(connection)}><RotateCw size={13}/>{t('重连', 'Reconnect')}</button>
          <button className="github-button" type="button" disabled={busy} onClick={() => void act(async () => {
            const removed = await bridge.githubDisconnect({ id: connection.id, revision: connection.revision });
            if (removed) return t(`已断开 @${connection.login}。可在 GitHub 设置中撤销该令牌。`,
              `Disconnected @${connection.login}. You can revoke the token in GitHub settings.`);
          })}><Unplug size={13}/>{t('断开', 'Disconnect')}</button>
        </div>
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
    <form className="github-stack github-section" onSubmit={event => { event.preventDefault(); connect(); }}>
      <h4>{t('添加连接', 'Add a connection')}</h4>
      <label className="github-field">{t('账户备注（可选）', 'Account label (optional)')}
        <input value={label} maxLength={60} disabled={accountDisabled} onChange={event => setLabel(event.target.value)}/>
      </label>
      {method === 'pat' && <p className="github-muted">{t('为需要的仓库创建细粒度令牌。点击连接后，在独立凭据窗口输入。',
        'Create a fine-grained token for the repositories you need. Enter it in the separate credential window that opens after Connect.')}</p>}
      {method === 'gh' && <label className="github-field">{t('gh 已登录的 GitHub 用户名', 'GitHub username signed in to gh')}
        <input required maxLength={39} value={login} disabled={accountDisabled} onChange={event => setLogin(event.target.value)}/>
      </label>}
      <div className="github-row">
        <button type="submit" className="github-button is-primary" disabled={accountDisabled || method === 'browser' && !clientId.trim()}><Link2 size={15}/>{t('连接 GitHub', 'Connect GitHub')}</button>
        {method === 'pat' && <GitHubLink url="https://github.com/settings/personal-access-tokens">{t('管理 GitHub 令牌', 'Manage GitHub tokens')}</GitHubLink>}
      </div>
    </form>
    {notice && <p className="github-status" role="status">{notice}</p>}
    {error !== undefined && <p className="github-error" role="alert">{gitHubError(error, t)}</p>}
  </section>;
}
