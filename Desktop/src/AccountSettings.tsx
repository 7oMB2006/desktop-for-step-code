import { Check, Cloud, ExternalLink, KeyRound, LogOut } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Settings } from './contracts';
import type { AccountRemoteReason } from './account-remote';
import './account-settings.css';
import { StepPlatformIcon } from './ProviderBrand';
import { CredentialStorageNotice } from './CredentialStorageNotice';
import { loginStorageReady, type CredentialStorageState } from './credential-storage';
export { StepPlatformIcon } from './ProviderBrand';

export function ProviderIcon({ size = 17 }: { size?: number }) {
  return <Cloud size={size} aria-hidden="true"/>;
}

const channels: Record<string, { title: string; zh: string; en: string }> = {
  step_plan: { title: 'Step Plan', zh: '中国大陆', en: 'Mainland China' },
  step_plan_oversea: { title: 'Step Plan', zh: '海外', en: 'International' },
  platform_cn: { title: 'API Key', zh: '中国大陆', en: 'Mainland China' },
  platform_oversea: { title: 'API Key', zh: '海外', en: 'International' },
};

export function AccountSettings({ settings, profile, onProfile, apiKey, onKey, loggingIn, busy, language, onLogin, onCancel, onLogout, allowance,
  remoteFeedback, onOpenRemote, platform = 'unknown', storageState = 'unchecked', onCheckStorage }: {
  settings: Settings; profile: string; onProfile: (id: string) => void;
  apiKey: string; onKey: (key: string) => void; loggingIn: boolean; busy: boolean;
  language: string; onLogin: () => void; onCancel: () => void; onLogout: () => void;
  allowance?: ReactNode;
  platform?: string; storageState?: CredentialStorageState; onCheckStorage?: () => void;
  remoteFeedback?: { reason: AccountRemoteReason | 'completed'; name?: string }; onOpenRemote?: () => void;
}) {
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const { account } = settings;
  const active = channels[account.profile ?? ''];
  const selected = settings.profiles.find(item => item.id === profile);
  const verified = account.loggedIn && account.validity === 'valid';
  const status = !account.loggedIn ? t('未登录', 'Not signed in') : verified ? t('已登录', 'Signed in') : account.validity === 'invalid' ? t('凭据已失效', 'Credential rejected') : t('已保存凭据 · 暂无法验证', 'Credential saved · Verification unavailable');
  const name = remoteFeedback?.name;
  const session = name ? t(`飞书会话「${name}」`, `Feishu session “${name}”`) : t('飞书会话', 'The Feishu session');
  const feedbackText = {
    'remote-input-pending': t(`${session}有待处理消息或正在切换。请先处理或撤回消息，或等会话切换完成，再更改账号。`,
      `${session} has pending input or is switching. Handle or withdraw pending messages, or wait for the switch to finish.`),
    'remote-task-active': t(`${session}正在运行或等待确认。请先完成或停止任务，再更改账号。`,
      `${session} is running or waiting for approval. Finish or stop its task before changing accounts.`),
    'remote-unavailable': t(`暂无法安全暂停${session}的转发，未更改账号。请检查远程访问后重试。`,
      `Could not safely pause forwarding for ${session}. The account was not changed. Check Remote Access and retry.`),
    'remote-paused': t('账号操作未完全完成。飞书配对仍保留，转发已暂停；请核对当前账号后再从远程访问选择会话。',
      'The account operation did not finish. Feishu remains paired, but forwarding is paused. Check the account before selecting a session in Remote Access.'),
    completed: t('飞书配对仍保留，转发已暂停。核对当前账号后，可到远程访问重新选择会话。',
      'Feishu remains paired, but forwarding is paused. Check the current account before selecting a session in Remote Access.'),
  };
  return <section className="account-settings">
    <h3>{t('阶跃账户', 'StepFun account')}</h3>
    <div className="account-identity">
      <span className="account-logo"><StepPlatformIcon size={30}/></span>
      <div className="account-identity-text"><strong>{active ? `${active.title} · ${t(active.zh, active.en)}` : t('阶跃开放平台', 'StepFun platform')}</strong><span className={`account-status${verified ? ' is-verified' : account.validity === 'invalid' ? ' is-invalid' : ''}`}><i/>{status}</span>{account.userId && <span className="account-user-id">UID {account.userId}</span>}</div>
      {account.loggedIn && <button className="account-logout" disabled={busy || loggingIn} onClick={onLogout}><LogOut size={15}/>{t('退出登录', 'Sign out')}</button>}
    </div>
    {remoteFeedback && <div className="account-remote-feedback">
      <p role={remoteFeedback.reason === 'completed' ? 'status' : 'alert'}>{feedbackText[remoteFeedback.reason]}</p>
      {onOpenRemote && <button type="button" onClick={onOpenRemote}>{t('打开远程访问', 'Open Remote Access')}</button>}
    </div>}
    {account.loggedIn && (allowance ?? <dl className="account-details"><div><dt>{active?.title === 'API Key' ? t('账户余额', 'Account balance') : t('套餐与额度', 'Plan and allowance')}</dt><dd>{t('当前接口未提供', 'Unavailable from the current API')}</dd></div></dl>)}
    <h4>{t('登录方式', 'Sign-in method')}</h4>
    <div className="account-channels" role="group" aria-label={t('登录方式', 'Sign-in method')}>
      {settings.profiles.map(item => {
        const channel = channels[item.id];
        const isSelected = profile === item.id;
        return <button type="button" key={item.id} className={`account-channel${isSelected ? ' is-selected' : ''}`} aria-pressed={isSelected} disabled={loggingIn} onClick={() => { onProfile(item.id); onKey(''); }}>
          <span className="account-channel-top">{item.credentialSource === 'browser' ? <StepPlatformIcon size={20}/> : <KeyRound size={20}/>}<span>{t(channel?.zh ?? item.title, channel?.en ?? item.title)}</span>{isSelected && <Check size={15}/>}</span>
          <strong>{channel?.title ?? item.title}</strong><small>{item.credentialSource === 'browser' ? t('浏览器授权', 'Browser authorization') : t('按量付费', 'Pay as you go')}</small>
        </button>;
      })}
    </div>
    <div className="account-login-area">
      {platform === 'linux' && onCheckStorage && <CredentialStorageNotice state={storageState} language={language} disabled={busy || loggingIn} onCheck={onCheckStorage}/>}
      {selected?.credentialSource === 'apiKey' && <label>API Key<input type="password" autoComplete="off" value={apiKey} onChange={event => onKey(event.target.value)}/></label>}
      <div className="button-row"><button className="primary" disabled={loggingIn || busy || !selected || !loginStorageReady(platform, storageState) || (selected.credentialSource === 'apiKey' && !apiKey.trim())} onClick={onLogin}><ExternalLink size={15}/>{loggingIn ? t('等待授权…', 'Waiting for sign-in…') : t('登录', 'Sign in')}</button>{loggingIn && <button onClick={onCancel}>{t('取消', 'Cancel')}</button>}</div>
    </div>
  </section>;
}
