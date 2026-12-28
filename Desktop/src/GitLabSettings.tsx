import { useRef, useState } from 'react';
import { Link2, RotateCw, Unplug } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import type { GitLabBridge, GitLabConnection } from './gitlab-contract';
import { gitLabError, gitLabTranslate, useGitLabRead, type GitLabLanguage } from './gitlab-ui';
import './gitlab.css';

const publicOrigin = 'https://gitlab.com';

export function GitLabSettings({ bridge, language, onChanged }: {
  bridge: GitLabBridge;
  language: GitLabLanguage;
  onChanged(): void;
}) {
  const t = gitLabTranslate(language);
  const lock = useRef(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [instance, setInstance] = useState('cloud');
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const read = useGitLabRead(() => bridge.gitlabStatus(), 'gitlab-settings', revision);
  const status = read.value;
  const reload = () => setRevision(value => value + 1);
  const run = async (action: () => Promise<boolean>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNotice(''); setError(undefined);
    try {
      if (await action()) { reload(); onChanged(); }
    } catch (error) {
      setError(error);
      reload();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const connect = (connection?: GitLabConnection) => void run(async () => {
    const origin = connection?.origin ?? (instance === 'cloud' ? publicOrigin : address.trim());
    let parsed: URL;
    try { parsed = new URL(origin); }
    catch { throw new Error('gitlab:BAD_INPUT'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('gitlab:BAD_INPUT');
    }
    const result = await bridge.gitlabConnect(connection
      ? { origin, label: connection.label, id: connection.id, revision: connection.revision }
      : { origin: parsed.origin, label: label.trim() || undefined });
    if (!result) return false;
    if (!connection) { setLabel(''); setAddress(''); }
    setNotice(t(`已验证并连接 @${result.login}。`, `Verified and connected @${result.login}.`));
    return true;
  });
  const disabled = busy || read.loading || read.error !== undefined;
  const credentialsDisabled = disabled || !status?.enabled || status.storageUnavailable;
  return <section className="gitlab-settings gitlab-stack" aria-label={t('GitLab 设置', 'GitLab settings')} aria-busy={busy || read.loading}>
    <h3>{t('GitLab 账户', 'GitLab accounts')}</h3>
    {status && <label className="settings-switch-row">
      <span>{t('启用 GitLab 工作区', 'Enable GitLab workspace')}</span>
      <input type="checkbox" role="switch" checked={status.enabled} disabled={disabled} onChange={event => {
        const enabled = event.currentTarget.checked;
        void run(async () => { await bridge.gitlabSetEnabled(enabled); return true; });
      }}/>
    </label>}
    {read.loading && <p className="gitlab-muted" role="status">{t('正在读取 GitLab 设置…', 'Loading GitLab settings…')}</p>}
    {(error !== undefined || read.error !== undefined) && <div className="gitlab-row">
      <p className="gitlab-error" role="alert">{gitLabError(error ?? read.error, t)}</p>
      {read.error !== undefined && <button type="button" className="gitlab-button" onClick={() => { setError(undefined); reload(); }}>
        <RotateCw size={14}/>{t('刷新设置', 'Refresh settings')}
      </button>}
    </div>}
    {status?.storageUnavailable && <p className="gitlab-error" role="alert">{t('此设备的加密凭据存储不可用。', 'Encrypted credential storage is unavailable on this device.')}</p>}
    {!!status?.connections.length && <ul className="workbench-list" aria-label={t('此设备上的连接', 'Connections on this device')}>
      {status.connections.map(connection => <li key={connection.id} className="gitlab-row gitlab-account-row">
        <div className="gitlab-grow">
          <strong>{connection.label || `@${connection.login}`}</strong>{connection.label && <span className="gitlab-muted"> @{connection.login}</span>}
          <div className="gitlab-muted">{connection.origin}</div>
        </div>
        <button type="button" className="gitlab-button" disabled={credentialsDisabled} onClick={() => connect(connection)}>
          <RotateCw size={14}/>{t('重连', 'Reconnect')}
        </button>
        <button type="button" className="gitlab-button" disabled={disabled || status.storageUnavailable} onClick={() => void run(async () => {
          const disconnected = await bridge.gitlabDisconnect({ id: connection.id, revision: connection.revision });
          if (disconnected) setNotice(t(`已断开 @${connection.login}。`, `Disconnected @${connection.login}.`));
          return disconnected;
        })}><Unplug size={14}/>{t('断开', 'Disconnect')}</button>
      </li>)}
    </ul>}
    {status?.enabled && <form className="gitlab-stack gitlab-section" onSubmit={event => { event.preventDefault(); connect(); }}>
      <h4>{t('添加连接', 'Add a connection')}</h4>
      <div className="gitlab-pair">
        <label className="gitlab-field">{t('实例', 'Instance')}
          <DisclosureSelect value={instance} disabled={credentialsDisabled} onChange={event => setInstance(event.currentTarget.value)}>
            <option value="cloud">GitLab.com</option>
            <option value="self-hosted">{t('自托管 GitLab', 'Self-managed GitLab')}</option>
          </DisclosureSelect>
        </label>
        <label className="gitlab-field">{t('账户备注（可选）', 'Account label (optional)')}
          <input maxLength={60} disabled={credentialsDisabled} value={label} onChange={event => setLabel(event.target.value)}/>
        </label>
      </div>
      {instance === 'self-hosted' && <label className="gitlab-field">{t('可信实例的 HTTPS 来源', 'Trusted instance HTTPS origin')}
        <input type="url" required autoComplete="off" spellCheck={false} maxLength={500} disabled={credentialsDisabled} value={address}
          onChange={event => setAddress(event.target.value)} placeholder="https://gitlab.example.com"/>
        <span className="gitlab-muted">{t('仅输入实例地址，不含项目路径。连接前需确认信任此实例。', 'Enter the instance address without a project path. Confirm trust before connecting.')}</span>
      </label>}
      <p className="gitlab-muted">{t('个人访问令牌只在独立凭据窗口输入，并加密保存在设备上。读取需 read_api 或 api；写入需 api 及相应项目权限。',
        'Enter the personal access token in the separate credential window. Tokens are encrypted on this device. Reads require read_api or api; writes require api and project permissions.')}</p>
      <div className="gitlab-row"><button type="submit" className="gitlab-button is-primary" disabled={credentialsDisabled}>
        <Link2 size={15}/>{t('连接 GitLab', 'Connect GitLab')}
      </button></div>
    </form>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
