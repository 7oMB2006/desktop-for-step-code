import { Cloud, ExternalLink, KeyRound, LogOut, UserRound } from 'lucide-react';
import { StepAccountRegion, stepProfiles, type StepRegion } from './StepAccountRegion';
import { useState, type ReactNode } from 'react';
import type { Settings } from './contracts';
import type { AccountRemoteReason } from './account-remote';
import './account-settings.css';
import { StepPlatformIcon } from './ProviderBrand';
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

function AccountAvatar({ image }: { image?: string }) {
  const [failed, setFailed] = useState(false);
  const localImage = image && image.length <= 350000 && /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(image);
  return <span className="account-avatar" aria-hidden="true">
    {localImage && !failed ? <img src={image} alt="" onError={() => setFailed(true)}/> : <UserRound size={28}/>}
  </span>;
}

export function AccountSettings({ settings, profile, onProfile, apiKey, onKey, loggingIn, busy, language, onLogin, onCancel, onLogout, allowance,
  remoteFeedback, onOpenRemote, onSavedChannel }: {
  settings: Settings; profile: string; onProfile: (id: string) => void;
  apiKey: string; onKey: (key: string) => void; loggingIn: boolean; busy: boolean;
  language: string; onLogin: () => void; onCancel: () => void; onLogout: () => void;
  allowance?: ReactNode;
  onSavedChannel?: (action: 'activate' | 'forget') => void;
  remoteFeedback?: { reason: AccountRemoteReason | 'completed'; name?: string }; onOpenRemote?: () => void;
}) {
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const { account } = settings;
  const active = account.loggedIn ? channels[account.profile ?? ''] : undefined;
  const saved = account.savedChannel;
  const reserve = saved && channels[saved.profile];
  const savedPlan = reserve?.title === 'Step Plan';
  const [confirmRemoval, setConfirmRemoval] = useState<string>();
  const plan = account.loggedIn && (account.profile === stepProfiles.plan.cn || account.profile === stepProfiles.plan.global);
  const uid = plan ? account.userId?.trim() : undefined;
  const identity = uid && account.identity?.userId === uid && account.identity.profile === account.profile ? account.identity : undefined;
  const nickname = identity?.nickname?.trim().slice(0, 80);
  const channel = active ? `${active.title} · ${t(active.zh, active.en)}` : t('阶跃开放平台', 'StepFun platform');
  const selected = settings.profiles.find(item => item.id === profile);
  const region = profile.endsWith('oversea') ? 'global' : 'cn';
  const method = selected?.credentialSource === 'apiKey' ? 'api' : 'plan';
  const locked = busy || loggingIn;
  const available = (kind: 'plan' | 'api', area: StepRegion) => settings.profiles.some(item =>
    item.id === stepProfiles[kind][area] && item.credentialSource === (kind === 'api' ? 'apiKey' : 'browser'));
  const choose = (kind: 'plan' | 'api', area: StepRegion) => {
    const id = stepProfiles[kind][area];
    if (id !== profile && available(kind, area)) { onKey(''); onProfile(id); }
  };
  const api = method === 'api';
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
      {plan ? <AccountAvatar key={identity?.avatarDataUrl} image={identity?.avatarDataUrl}/>
        : <span className="account-logo" aria-hidden="true">{active?.title === 'API Key' ? <KeyRound size={26}/> : <StepPlatformIcon size={30}/>}</span>}
      <div className="account-identity-text">
        <strong>{nickname ? <bdi>{nickname}</bdi> : uid ? <span className="account-user-id">UID {uid}</span> : channel}</strong>
        {nickname && <span className="account-user-id">UID {uid}</span>}
        <div className="account-summary">
          {uid && <span>{channel}</span>}
          <span className={`account-status${verified ? ' is-verified' : account.validity === 'invalid' ? ' is-invalid' : ''}`}><i/>{status}</span>
        </div>
      </div>
      {account.loggedIn && <button className="account-logout" disabled={locked} onClick={onLogout}><LogOut size={15}/>{reserve ? t('退出并清除两种凭据', 'Sign out and clear both credentials') : t('退出登录', 'Sign out')}</button>}
    </div>
    {saved && reserve && onSavedChannel && <div className="account-saved">
      {savedPlan ? <AccountAvatar/> : <KeyRound size={20} aria-hidden="true"/>}
      <div className="account-identity-text">
        <strong>{savedPlan && saved.userId ? `UID ${saved.userId}` : reserve.title}</strong>
        <span className="account-summary">{savedPlan ? t('已保留阶跃账户', 'Saved Step account') : t('已保存 · 未启用', 'Saved · Inactive')} · {t(reserve.zh, reserve.en)}</span>
      </div>
      <div className="button-row">
        {confirmRemoval === saved.revision ? <>
          <button disabled={locked} onClick={() => setConfirmRemoval(undefined)}>{t('取消', 'Cancel')}</button>
          <button disabled={locked} onClick={() => onSavedChannel('forget')}>{savedPlan ? t('确认退出阶跃账户', 'Confirm Step sign-out') : t('确认移除 API Key', 'Confirm key removal')}</button>
        </> : <>
          <button disabled={locked} onClick={() => onSavedChannel('activate')}>{savedPlan ? t('切回 Step Plan', 'Switch to Step Plan') : t('切换到 API · 按量计费', 'Switch to API · Pay as you go')}</button>
          <button disabled={locked} onClick={() => setConfirmRemoval(saved.revision)}>{savedPlan ? t('退出阶跃账户', 'Sign out of Step') : t('移除密钥', 'Remove key')}</button>
        </>}
      </div>
    </div>}
    {remoteFeedback && <div className="account-remote-feedback">
      <p role={remoteFeedback.reason === 'completed' ? 'status' : 'alert'}>{feedbackText[remoteFeedback.reason]}</p>
      {onOpenRemote && <button type="button" onClick={onOpenRemote}>{t('打开远程访问', 'Open Remote Access')}</button>}
    </div>}
    {account.loggedIn && (allowance ?? <dl className="account-details"><div><dt>{active?.title === 'API Key' ? t('账户余额', 'Account balance') : t('套餐与额度', 'Plan and allowance')}</dt><dd>{t('当前接口未提供', 'Unavailable from the current API')}</dd></div></dl>)}
    <h4>{account.loggedIn ? t('管理登录凭据', 'Manage credentials') : t('登录方式', 'Sign-in method')}</h4>
    <div className="account-login-area">
      <div className="workbench-segmented account-method" role="group" aria-label={t('登录方式', 'Sign-in method')}>
        <button type="button" aria-pressed={!api} disabled={locked || !available('plan', region)}
          onClick={() => choose('plan', region)}><StepPlatformIcon size={16}/>{t('阶跃账户', 'Step account')}</button>
        <button type="button" aria-pressed={api} disabled={locked || !available('api', region)}
          onClick={() => choose('api', region)}><KeyRound size={15}/>{t('独立 API Key', 'Standalone API key')}</button>
      </div>
      <StepAccountRegion region={region} language={language} disabled={locked}
        available={area => available(method, area)} onChange={area => choose(method, area)}/>
      {api && <label>API Key<input type="password" autoComplete="off" disabled={locked} value={apiKey} onChange={event => onKey(event.target.value)}/></label>}
      <p className="account-billing">{api
        ? account.loggedIn ? t('连接后启用按量计费，替换已保存的 API Key，保留阶跃账户。', 'Connecting activates pay-as-you-go billing and replaces any saved API key. Your Step account is retained.')
          : t('API 调用按量计费，与 Step Plan 套餐分开结算。', 'API calls are billed separately from Step Plan.')
        : t('登录后使用 Step Plan，保留独立 API Key，不会自动转为 API 计费。', 'Signing in uses Step Plan and keeps any API key. API billing is never enabled automatically.')}</p>
      <div className="button-row"><button className="primary" disabled={locked || !available(method, region) || (api && !apiKey.trim())}
        onClick={onLogin}>{api ? <KeyRound size={15}/> : <ExternalLink size={15}/>}
        {loggingIn ? api ? t('正在连接…', 'Connecting…') : t('等待授权…', 'Waiting for sign-in…')
          : api ? t('连接 API Key', 'Connect API key') : account.loggedIn && active?.title === 'Step Plan'
            ? t('重新授权', 'Sign in again') : t('登录阶跃账户', 'Sign in to Step')}</button>
        {loggingIn && !api && <button onClick={onCancel}>{t('取消', 'Cancel')}</button>}</div>
    </div>
  </section>;
}
