import { useRef, useState } from 'react';
import { Link2, RotateCw, Unplug } from 'lucide-react';
import type { GitHubBridge, GitHubConnection, GitHubStatus } from './github-contract';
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
    const saved = await bridge.githubConnect(connection
      ? { id: connection.id, revision: connection.revision } : { label: label.trim() || undefined });
    if (!saved) return;
    setLabel('');
    return t(`已验证并保存 @${saved.login}。`, `Verified and saved @${saved.login}.`);
  });
  const accountDisabled = busy || !status.enabled || status.storageUnavailable;
  return <section className="github-settings" data-settings-anchor="github-accounts" aria-busy={busy}>
    <h3>{t('GitHub 账户', 'GitHub accounts')}</h3>
    <label className="github-row">
      <input type="checkbox" checked={status.enabled} disabled={busy} onChange={event => {
        const enabled = event.currentTarget.checked;
        void act(() => bridge.githubSetEnabled(enabled));
      }}/>
      {t('启用 GitHub 工作区', 'Enable GitHub workspace')}
    </label>
    <p className="github-muted">{t('此设备保存 GitHub API 连接。项目可设默认账户，会话可单独选择。',
      'GitHub API connections are stored on this device. Set a project default and select an override per conversation.')}</p>
    {status.storageUnavailable && <p role="alert" className="github-error">{t('此设备的加密凭据存储不可用。', 'Encrypted credential storage is unavailable on this device.')}</p>}
    {status.connections.length > 0 && <ul className="github-item-list" aria-label={t('此设备上的连接', 'Connections on this device')}>
      {status.connections.map(connection => <li key={connection.id} className="github-stack">
        <div className="github-row">
          <div className="github-grow"><strong>{connection.label}</strong> <span className="github-muted">@{connection.login}</span></div>
          <button className="github-button" type="button" disabled={accountDisabled} onClick={() => connect(connection)}><RotateCw size={13}/>{t('重连', 'Reconnect')}</button>
          <button className="github-button" type="button" disabled={busy} onClick={() => void act(async () => {
            const removed = await bridge.githubDisconnect({ id: connection.id, revision: connection.revision });
            if (removed) return t(`已断开 @${connection.login}。可在 GitHub 设置中撤销该令牌。`,
              `Disconnected @${connection.login}. You can revoke the token in GitHub settings.`);
          })}><Unplug size={13}/>{t('断开', 'Disconnect')}</button>
        </div>
      </li>)}
    </ul>}
    <form className="github-stack github-section" onSubmit={event => { event.preventDefault(); connect(); }}>
      <h4>{t('添加连接', 'Add a connection')}</h4>
      <label className="github-field">{t('账户备注（可选）', 'Account label (optional)')}
        <input value={label} maxLength={60} disabled={accountDisabled} onChange={event => setLabel(event.target.value)}/>
      </label>
      <p className="github-muted">{t('为需要的仓库创建细粒度令牌。点击连接后，在独立凭据窗口输入。',
        'Create a fine-grained token for the repositories you need. Enter it in the separate credential window that opens after Connect.')}</p>
      <div className="github-row">
        <button type="submit" className="github-button is-primary" disabled={accountDisabled}><Link2 size={15}/>{t('连接 GitHub', 'Connect GitHub')}</button>
        <GitHubLink url="https://github.com/settings/personal-access-tokens">{t('管理 GitHub 令牌', 'Manage GitHub tokens')}</GitHubLink>
      </div>
    </form>
    {notice && <p className="github-status" role="status">{notice}</p>}
    {error !== undefined && <p className="github-error" role="alert">{gitHubError(error, t)}</p>}
  </section>;
}
