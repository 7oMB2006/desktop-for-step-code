import { useEffect, useId, useRef, useState } from 'react';
import { FolderOpen, RefreshCw } from 'lucide-react';
import type { NativeStepMarketAction, NativeStepMarketBridge, NativeStepMarketPackage, NativeStepMarketView } from './native-step-market';

type Translate = (cn: string, en: string) => string;

export function NativeStepMarket({ invoke, language, openSession }: {
  invoke: NativeStepMarketBridge['nativeStepMarket'];
  language: string;
  openSession?(id: string): Promise<void>;
}) {
  const t: Translate = (cn, en) => language === 'zh' ? cn : en;
  const [view, setView] = useState<NativeStepMarketView>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const operating = useRef(false);
  const run = async (action: NativeStepMarketAction) => {
    if (operating.current) return;
    operating.current = true;
    setPending(true);
    setError('');
    try {
      const next = await invoke(action);
      if (next) setView(next);
    } catch (error) {
      setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '') : String(error));
    } finally {
      operating.current = false;
      setPending(false);
    }
  };
  useEffect(() => { void run({ type: 'list' }); }, [invoke]);
  return <section className="pc-sources pc-native-step" aria-label={t('本地原生 Step 扩展', 'Local native Step extensions')} aria-busy={pending}>
    <div className="pc-section-title pc-local-actions">
      <h3>{t('本地原生 Step 扩展', 'Local native Step extensions')}</h3>
      <button type="button" disabled={pending} onClick={() => void run({ type: 'install' })}>
        <FolderOpen size={15}/>{t('安装本地包或升级', 'Install or upgrade from folder')}</button>
      <button type="button" disabled={pending} onClick={() => void run({ type: 'list' })}>
        <RefreshCw size={15}/>{t('刷新会话', 'Refresh conversations')}</button>
    </div>
    <p>{t('普通市场插件使用各自的权限。原生扩展在单独的 Step CLI 中以你的系统用户身份运行，可以访问你的文件和网络。独立进程不提供安全沙箱。',
      'Regular marketplace plugins use their own permissions. Native extensions run in a separate Step CLI as your OS user and can access your files and network. The separate process is not a security sandbox.')}</p>
    <p>{t('请选择原始 Step 包目录，其中的 package.json 必须声明 pi.extensions。含依赖的包须先在外部用 npm v3 锁和本地缓存离线准备。仅支持 JavaScript/TypeScript 扩展及纯 JS 依赖，不支持在线目录、压缩包或安装脚本。',
      'Choose the original Step package folder with pi.extensions in package.json. Prepare dependencies outside Desktop from an npm v3 lock and a local cache. This supports JavaScript/TypeScript extensions and pure-JS dependencies. Online catalogs, archives and install scripts are unsupported.')}</p>
    <p><code>npm ci --offline --omit=dev --ignore-scripts --no-bin-links</code></p>
    <p>{t('每个会话只能绑定一个原生扩展。模型需要在单独的 Step 配置目录中设置，桌面账户、普通插件和浏览器授权不会传入。',
      'Each conversation can use one native extension. Configure a model in the separate Step configuration folder. Desktop accounts, regular plugins and browser grants are not passed through.')}</p>
    {error && <div className="cap-error" role="alert">{error}</div>}
    {view?.packages.length === 0 && <p className="pc-list-empty">{t('尚未安装本地原生扩展。', 'No local native extensions installed.')}</p>}
    {view?.packages.map(pkg => <PackageCard key={pkg.name} pkg={pkg} sessions={view.sessions} pending={pending}
      run={run} t={t} openSession={openSession && (async id => {
        setError('');
        try { await openSession(id); }
        catch (error) { setError(error instanceof Error ? error.message : String(error)); }
      })}/>)}
  </section>;
}

function PackageCard({ pkg, sessions, pending, run, t, openSession }: {
  pkg: NativeStepMarketPackage;
  sessions: NativeStepMarketView['sessions'];
  pending: boolean;
  run(action: NativeStepMarketAction): Promise<void>;
  t: Translate;
  openSession?(id: string): Promise<void>;
}) {
  const id = useId();
  const [sessionId, setSessionId] = useState(pkg.sessionId ?? '');
  const [revision, setRevision] = useState('');
  const bound = sessions.find(session => session.id === pkg.sessionId);
  const chosen = sessions.find(session => session.id === sessionId);
  const release = bound?.open ? bound : chosen?.open ? chosen : undefined;
  const historical = pkg.history.find(item => item.sha256 === revision);
  const selected = { name: pkg.name, sha256: pkg.current.sha256 };
  return <article className="pc-native-package" aria-label={pkg.name}>
    <header className="pc-section-title">
      <h3>{pkg.name} <small>v{pkg.current.version}</small></h3>
      <span className="pc-status">{pkg.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}</span>
    </header>
    <dl>
      <div><dt>{t('本地来源', 'Local source')}</dt><dd>{pkg.current.source}</dd></div>
      <div><dt>SHA-256</dt><dd><code>{pkg.current.sha256}</code></dd></div>
      {pkg.sessionId && <div><dt>{t('绑定会话', 'Assigned conversation')}</dt>
        <dd>{bound ? `${bound.label} · ${bound.cwd}` : pkg.sessionId}</dd></div>}
    </dl>
    {!pkg.enabled && <div className="pc-native-field">
      <label htmlFor={`${id}-session`}>{t('已保存的本机会话', 'Saved local conversation')}</label>
      <select id={`${id}-session`} value={sessionId} disabled={pending} onChange={event => setSessionId(event.target.value)}>
        <option value="">{t('选择会话', 'Choose a conversation')}</option>
        {sessions.map(session => <option key={session.id} value={session.id}>{session.label} · {session.cwd}</option>)}
      </select>
    </div>}
    {pkg.history.length > 0 && <div className="pc-native-field">
      <label htmlFor={`${id}-history`}>{t('版本历史', 'Revision history')}</label>
      <select id={`${id}-history`} value={revision} disabled={pending} onChange={event => setRevision(event.target.value)}>
        <option value="">{t('选择历史版本', 'Choose a saved revision')}</option>
        {pkg.history.map(item => <option key={item.sha256} value={item.sha256}>v{item.version} · {item.sha256}</option>)}
      </select>
      {historical && <button type="button" disabled={pending} onClick={() => void run({ type: 'select', ...selected, revision: historical.sha256 })}>
        {t('切换至此版本（保持停用）', 'Select this revision (disabled)')}</button>}
    </div>}
    {release && <p>{t('先切换到其他会话，再关闭这里的空闲运行时，才能更改扩展或会话绑定。',
      'Switch to another conversation and close this idle runtime before changing the extension or its assignment.')}</p>}
    <div className="pc-native-actions">
      {release && <button type="button" disabled={pending} onClick={() => void run({ type: 'release', sessionId: release.id })}>
        {t('关闭空闲运行时', 'Close idle runtime')}</button>}
      {pkg.enabled ? <>
        <button type="button" disabled={pending || !bound || !openSession} onClick={() => void openSession?.(pkg.sessionId!)}>
          {t('打开绑定会话', 'Open assigned conversation')}</button>
        <button type="button" disabled={pending} onClick={() => void run({ type: 'disable', ...selected })}>
          {t('停用', 'Disable')}</button>
      </> : <button type="button" className="primary" disabled={pending || !chosen || chosen.open} onClick={() => void run({
        type: 'enable', ...selected, sessionId,
      })}>{t('审查并启用', 'Review and enable')}</button>}
      <button type="button" disabled={pending} onClick={() => void run({ type: 'runtimeFolder', ...selected })}>
        {t('打开独立 Step 配置目录', 'Open separate Step configuration')}</button>
      <button type="button" className="pc-danger-button" disabled={pending} onClick={() => void run({ type: 'uninstall', ...selected })}>
        {t('卸载', 'Uninstall')}</button>
    </div>
  </article>;
}
