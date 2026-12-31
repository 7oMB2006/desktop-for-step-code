import { useEffect, useRef } from 'react';
import { ArrowUpRight, Check, CircleAlert, Clock, LoaderCircle, RotateCcw, Trash2, X } from 'lucide-react';
import { capabilityErrorText, capabilityWarningText, pluginUpdateErrorText } from './capability-errors';
import { CapabilityDisclosure } from './CapabilitySettings';
import { pluginCapabilityNames } from './PluginAccess';
import { PluginInstanceRing, type PluginInstancePhase } from './PluginInstanceRing';
import { pluginRemovalInProgress, pluginUpdateSessionRecovered, type PluginUpdateOperation, type PluginUpdatePreflight,
  type PluginUpdateRestorationFailure, type PluginUpdateSession, type PluginUpdateSessionReason } from './plugin-update';

export interface PluginUpdatePanel {
  intent?: 'remove';
  pluginId: string; name: string; preflight?: PluginUpdatePreflight;
  operation?: PluginUpdateOperation; running: boolean; error?: string;
  version?: string; checkUnavailable?: boolean; automatic?: boolean;
}
export function pluginUpdateChangeText(code: string, zh: boolean, field?: string) {
  if (code === 'capability-added' && field) {
    const name = pluginCapabilityNames[field]?.[zh ? 0 : 1] ?? field;
    return zh ? `新增${name}，需单独授权` : `New: ${name}. Requires separate approval.`;
  }
  const labels: Record<string, [string, string]> = {
    'presentation': ['显示信息调整，保留配置', 'Presentation changes; settings retained'],
    'options-extended': ['枚举选项扩展，保留原选择', 'Options extended; existing selection retained'],
    'optional-added': ['新增可选设置，未设置的值仍留空', 'Optional setting added; missing values stay unset'],
    'configuration-added': ['首次提供配置，更新后需设置，不继承旧秘密或授权', 'First configuration added; configure after updating, without inheriting legacy secrets or authorization'],
    'required-relaxed': ['必填改为选填，保留已保存的值', 'Required setting is now optional; saved values are retained'],
    'host-reconfigure': ['保留独立配置；更新后须重新选择调用来源并重新授权', 'Independent settings are retained; select sources and authorize again after updating'],
    'host-retained': ['保留原有模型选择和匹配的长期授权', 'Existing model selections and matching persistent permissions are retained'],
    'input-required': ['新增必填设置，本轮暂不支持补填升级', 'Required setting added; fill-in upgrades are not supported yet'],
    'default-changed': ['默认值发生变化，需要单独确认旧用户行为', 'Default changed; existing behavior needs separate review'],
    'field-removed': ['删除或重命名字段，暂不支持自动迁移', 'Removed or renamed field; automatic migration is unsupported'],
    'type-changed': ['字段类型变化，暂不支持自动迁移', 'Field type changed; automatic migration is unsupported'],
    'constraint-changed': ['字段约束变化，暂不支持自动迁移', 'Field constraints changed; automatic migration is unsupported'],
    'option-removed': ['移除了原枚举选项，暂不支持自动迁移', 'An existing option was removed; migration is unsupported'],
    'secret-added': ['新增秘密字段，需要重新检查授权边界', 'A secret field was added; authorization review is required'],
    'consumer-changed': ['配置消费者变化，暂不支持迁移', 'Configuration consumer changed; migration is unsupported'],
    'consumer-unsupported': ['不是受支持的独立 stdio 配置消费者', 'Not a supported independent stdio consumer'],
    'host-migration-unsupported': ['宿主模式的配置迁移暂不支持', 'Host-mode configuration migration is not supported yet'],
    'schema-added-or-removed': ['新增或移除配置清单，暂不支持自动迁移', 'Configuration declaration added or removed; migration is unsupported'],
    'invalid-schema': ['配置声明无效或含未知字段', 'Invalid configuration declaration or unknown properties'],
    'services-changed': ['服务结构、默认开关或凭据边界变化', 'Service structure, defaults or credential boundary changed'],
    'session-busy': ['有会话仍有任务或受保护的运行状态，请处理后重新检查', 'A session has work or protected runtime state; resolve it and check again'],
    'background-commands-running': ['后台命令尚未结束，插件占用不会强行释放', 'Background commands are still running. Their sessions will not be forcibly released'],
    'runtime-unknown': ['无法确认会话状态，不会强行停止', 'Session state is unknown; it will not be forcibly stopped'],
    'runtime-ownership-unknown': ['无法核实插件占用，请等待运行时连接后重新检查', 'Plugin ownership could not be verified. Wait for the runtime to connect, then check again'],
    'runtime-state-unknown': ['无法核实会话是否空闲，请重新检查', 'Session activity could not be verified. Check again'],
    'runtime-protected': ['以下运行实例受 Remote 或外部任务保护', 'These runtimes are managed by Remote or an external task'],
    'remote-maintenance-unavailable': ['暂无法暂停远程回传，请检查对应会话的远程连接', 'Remote forwarding could not be paused. Check the affected remote connection'],
    'runtime-plugin-starting': ['插件仍在启动，请等待后重新检查', 'The plugin is still starting. Wait, then check again'],
    'runtime-cleanup-unconfirmed': ['尚无法确认旧进程已退出。请稍后重新检查；仍失败时，退出并重新打开 DFSC', 'Could not verify process exit. Check again shortly. If it persists, quit and reopen DFSC'],
    'runtime-changed': ['会话状态已变化，请重新检查', 'Session state changed; check again'],
    'runtime-history-unavailable': ['会话尚无可用的持久历史，不能安全重启。请先关闭未保存的空会话；若已有历史，请保留现场并检查', 'Saved session history is unavailable, so restart is blocked. Close unsaved empty sessions; preserve and review any existing history'],
    'release-unsupported': ['当前平台尚未提供可验证的自动释放', 'Verified automatic release is not available on this platform'],
  };
  return labels[code]?.[zh ? 0 : 1] ?? (zh ? '此变化暂不支持自动处理' : 'This change cannot be handled automatically');
}
const sessionReasons: Record<PluginUpdateSessionReason, [string, string]> = {
  'cleanup-unconfirmed': ['插件失败，退出未确认', 'Plugin failed; exit unverified'],
  'ownership-unknown': ['无法核实插件占用', 'Plugin ownership unverified'],
  'plugin-starting': ['等待插件启动结束', 'Waiting for plugin startup'],
  'remote-attached': ['请先退出此会话的回传', 'Stop forwarding this session first'],
  external: ['由外部任务管理', 'Managed by an external task'],
  'shared-runtime-busy': ['等待会话空闲，非插件占用', 'Waiting for idle; not a plugin owner'],
  'target-runtime-busy': ['插件未释放，等待会话空闲', 'Plugin not released; waiting for idle'],
  'background-commands-running': ['后台命令仍在运行', 'Background commands still running'],
  'runtime-state-unknown': ['无法核实会话状态', 'Session state unverified'],
  'history-unavailable': ['缺少可恢复的会话历史', 'No restorable session history'],
  'release-unsupported': ['请先手动重启会话', 'Restart the session manually first'],
  'pending-approval': ['有待处理的审批', 'Approval pending'],
  'queued-input': ['有消息排队', 'Messages are queued'],
  'remote-input-pending': ['有远程消息待处理', 'Remote input still pending'],
  'remote-task-active': ['远程任务正在运行', 'Remote task running'],
  'remote-unavailable': ['暂无法暂停远程回传', 'Remote forwarding cannot be paused yet'],
};
const restorationReasons: Record<PluginUpdateRestorationFailure, [string, string]> = {
  'release-unconfirmed': ['无法确认旧运行时已释放', 'Previous runtime release unverified'],
  'runtime-open': ['新运行时连接未确认', 'New runtime connection unverified'],
  'session-identity': ['未能接回原会话', 'Original session could not be reopened'],
  history: ['会话记录校验未通过', 'Conversation history did not match'],
  model: ['模型或思考档位未恢复', 'Model or thinking level could not be restored'],
  permission: ['无法确认会话权限', 'Session permissions could not be verified'],
  unconfirmed: ['运行时恢复未确认', 'Runtime recovery unverified'],
};
export function PluginUpdateDialog({ panel, open, language, busy, onClose, onApply, onCheck, onSession, onRemote, onWait, onCancelWait }: {
  panel?: PluginUpdatePanel; open: boolean; language: string; onClose(): void; onApply(clearStorage?: boolean): void; onCheck(): void;
  busy?: boolean;
  onSession?(sessionId: string): void;
  onRemote?(sessionId?: string): void;
  onWait?(clearStorage?: boolean): void;
  onCancelWait?(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cleanup = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const lastPanel = useRef(panel);
  if (panel) lastPanel.current = panel;
  const zh = language === 'zh', t = (cn: string, en: string) => zh ? cn : en;
  useEffect(() => {
    if (open && panel && !dialog.current?.open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
    } else if (!open && dialog.current?.open) {
      dialog.current.close();
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    }
  }, [open, Boolean(panel)]);
  panel = panel ?? lastPanel.current;
  if (!panel) return null;
  const { preflight, operation } = panel;
  const removing = panel.intent === 'remove';
  const waiting = operation?.phase === 'waiting';
  const cancelled = operation?.phase === 'cancelled';
  const running = panel.running || Boolean(removing && !waiting && pluginRemovalInProgress(operation));
  const needsRelease = preflight?.readiness === 'needs-release';
  const blocked = preflight?.readiness === 'blocked';
  const canWait = removing && preflight?.canWaitForIdle && onWait;
  const ready = preflight?.readiness === 'ready';
  const confirmRemoval = removing && ready && !operation && !running;
  const closeFrontend = preflight?.frontendRunning;
  const sessions: (PluginUpdateSession | PluginUpdateOperation['sessions'][number])[] = operation?.sessions ?? preflight?.sessions ?? [];
  const backgroundCommandsRunning = sessions.some(item => item.reason === 'background-commands-running');
  const pauseRemote = (needsRelease || canWait) && sessions.some(item => item.remotePause);
  const remoteNeedsAttention = operation?.sessions.some(item => item.remote === 'not-restored');
  const showAffectedSessions = !running && (waiting || (!operation && (blocked || pauseRemote || !removing))
    || remoteNeedsAttention || removing && operation?.phase === 'attention');
  const phases = sessions.map((item): PluginInstancePhase => {
    if (!('restoration' in item)) return item.status === 'idle' ? 'idle' : item.status === 'busy' ? 'occupied' : 'unknown';
    if (item.restoration === 'unknown') return 'unknown';
    if (item.restoration === 'failed') return 'failed';
    if (pluginUpdateSessionRecovered(item)) return 'done';
    return item.restoration === 'pending' && running ? 'loading' : 'cancelled';
  });
  const count = `${phases.filter(item => item === (operation ? 'done' : 'idle')).length}/${sessions.length}`;
  const countLabel = operation ? t(`${count} 已恢复`, `${count} restored`) : t(`${count} 可释放`, `${count} ready to release`);
  const title = waiting ? t('正在等待会话空闲', 'Waiting for sessions to be idle')
    : cancelled ? t('已取消卸载', 'Uninstall cancelled')
    : operation ? operation.installation === 'committed' ? removing ? t('插件已卸载', 'Plugin uninstalled') : t('新版已安装', 'New version installed')
    : operation.installation === 'unknown' ? removing ? t('卸载结果待核对', 'Removal outcome needs review') : t('更新结果待核对', 'Update outcome needs review')
      : removing ? t('尚未卸载', 'Not uninstalled') : t('尚未更新', 'Not updated')
    : canWait ? t('会话仍在使用中', 'Sessions are still busy')
      : needsRelease ? t('需要释放会话占用', 'Sessions need to release this plugin')
      : ready ? removing ? t('确认卸载插件', 'Confirm plugin removal') : t('确认更新插件', 'Confirm plugin update')
        : panel.checkUnavailable ? t('插件配置记录不匹配', 'Plugin configuration mismatch')
          : blocked && !removing ? t('暂不能更新', 'Update blocked')
            : t('需要重新检查', 'Check again before proceeding');
  const phase = operation?.phase;
  const stage = phase === 'releasing' ? t('正在释放占用', 'Releasing sessions')
    : phase === 'applying' ? removing ? t('正在卸载插件', 'Uninstalling plugin') : t('正在应用更新', 'Applying update')
      : phase === 'restoring' ? t('正在恢复会话', 'Restoring sessions') : title;
  const version = operation?.version ?? preflight?.version ?? panel.version;
  const sessionList = <ul className="pc-update-sessions">{sessions.map(item => <li key={item.runtimeId}>
    <span>{item.name}</span><small>{!waiting && 'restoration' in item ? item.restoration === 'restored' ? t('会话已恢复', 'Session restored')
      : item.restoration === 'reconnected' ? t('已重新连接', 'Reconnected')
        : item.restoration === 'failed' ? t('未恢复', 'Not restored')
          + (item.restorationFailure ? t('：', ': ') + restorationReasons[item.restorationFailure][zh ? 0 : 1] : '')
        : item.restoration === 'unknown' ? t('状态待核对', 'Needs review')
          : item.restoration === 'untouched' ? t('未中断', 'Not interrupted') : t('待恢复', 'Pending restoration')
      : item.remotePause && item.status === 'idle' ? t('空闲，将暂停远程回传', 'Idle; Remote forwarding will pause')
      : item.reason ? sessionReasons[item.reason][zh ? 0 : 1]
      : item.status === 'idle' ? needsRelease ? t('空闲，将重启', 'Idle; will restart') : t('空闲', 'Idle')
        : item.status === 'busy' ? t('需先处理任务', 'Work needs attention') : t('状态未知', 'Unknown')}
      {'remote' in item && (item.remote === 'restored' ? t(' · 回传已恢复', ' · Forwarding resumed')
        : item.remote === 'not-restored' ? t(' · 回传未恢复', ' · Forwarding not restored')
          : item.remote === 'paused' ? t(' · 回传已暂停', ' · Forwarding paused') : null)}</small>
    {!running && (item.reason === 'remote-attached' || item.reason === 'remote-unavailable'
      || 'remote' in item && item.remote === 'not-restored') && onRemote ? <button className="icon-button"
      aria-label={t('查看远程会话', 'View remote session')} data-tooltip={t('查看远程会话', 'View remote session')}
      onClick={() => onRemote(item.sessionId)}><ArrowUpRight size={14}/></button>
      : !running && (removing || !needsRelease) && item.sessionId && onSession && <button className="icon-button"
      aria-label={t(`查看会话 ${item.name}`, `View session ${item.name}`)} data-tooltip={t('打开会话', 'Open session')}
      onClick={() => onSession(item.sessionId!)}><ArrowUpRight size={14}/></button>}
  </li>)}</ul>;
  return <dialog ref={dialog} className="pc-dialog pc-update-dialog" aria-label={removing ? t('卸载插件', 'Uninstall plugin') : t('插件更新', 'Plugin update')}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2>{confirmRemoval ? title : panel.name}</h2><button className="icon-button" aria-label={removing ? t('关闭卸载详情', 'Close removal details') : t('关闭更新详情', 'Close update details')}
      onClick={onClose}><X size={16}/></button></header>
    {confirmRemoval ? <div className="pc-removal-target" role="status">
      <strong>{panel.name}</strong>{version && <span>v{version}</span>}
    </div> : <div className="pc-update-dialog-status" role="status" aria-live="polite">
      {running ? <LoaderCircle size={17} className="pc-spin"/> : waiting ? <Clock size={17}/>
        : operation?.phase === 'done' ? <Check size={17}/> : <CircleAlert size={17}/>}
      <strong>{running ? stage : title}</strong>{version && <span>v{version}</span>}
    </div>}
    {!operation && removing && <p>{preflight?.readiness === 'needs-release' ? t(
      '将暂停以下空闲会话，卸载插件后恢复原会话。运行时临时状态会重置，会话记录不会删除。',
      'Pause these idle sessions, uninstall the plugin, then restore the conversations. Runtime-only state resets; conversation history is not deleted.')
      : canWait ? backgroundCommandsRunning ? t(
        '后台命令不会被自动停止。等会话空闲后，DFSC 会释放占用、卸载插件并恢复会话。聊天记录会保留。',
        'Background commands will not be stopped automatically. Once sessions are idle, DFSC will release them, uninstall the plugin, and restore the conversations. Chat history is kept.')
        : t('DFSC 会等任务结束，再释放占用、卸载插件并恢复相关会话。运行时临时状态会重置，会话记录不会删除。',
          'DFSC will wait for work to finish, release affected sessions, uninstall the plugin, and restore those sessions. Runtime-only state resets; conversation history is not deleted.')
      : preflight?.readiness === 'blocked' ? t('请按下方原因处理后重新检查。不会强行停止任务或删除会话记录。', 'Review the reasons below, then check again. Work will not be forcibly stopped and history will not be deleted.')
        : t('卸载后将不再加载此插件，已有会话记录会保留。', 'The plugin will no longer load. Conversation history is not deleted.')}</p>}
    {!operation && closeFrontend && !removing && <p>{blocked
      ? t('此插件的后台服务正在运行。更新条件满足前，不会关闭服务。', 'This plugin’s background service will keep running while the update is blocked.')
      : t('更新前需要关闭此插件的后台服务和已打开的插件界面。请先保存工作。其他插件的服务不会停止。',
        'Updating will stop this plugin’s background service and close its open panels. Save your work first. Other plugin services will keep running.')}</p>}
    {!operation && closeFrontend && removing && <p>{blocked
      ? t('此插件的前端服务仍在运行。在满足上面的卸载条件前，不会关闭服务。',
        'This plugin’s frontend service is running. It will not stop until the removal conditions are met.')
      : t('卸载前需要关闭此插件的前端服务，已打开的前端面板也会关闭。其他插件的服务不会停止。',
        'This plugin’s frontend service must stop before uninstalling. Its open frontend panels will close. Other plugin services will keep running.')}</p>}
    {open && removing && preflight?.canClearStorage && !running && (ready || needsRelease || canWait) &&
      <label className="pc-removal-cleanup" key={preflight.token}>
        <input type="checkbox" ref={cleanup} disabled={busy}/>
        <span>{t('同时删除插件数据', 'Also delete plugin data')}
          <small>{t('永久删除本次安装的偏好、托管数据和缓存，保留旧版目录。',
            'Permanently delete preferences, managed data and cache for this installation. Legacy directories are kept.')}</small>
        </span>
      </label>}
    {waiting && <p>{t('关闭此窗口仍会继续等待。退出 DFSC 或等待超过 30 分钟将取消自动卸载。',
      'Closing this dialog keeps the request active. Quitting DFSC or waiting more than 30 minutes cancels automatic uninstall.')}</p>}
    {waiting && <p>{operation.clearStorage
      ? t('卸载后将清除本次安装的偏好、托管数据和缓存。', 'Preferences, managed data and cache will be cleared after removal.')
      : t('卸载后保留插件存储。', 'Plugin storage will be retained.')}</p>}
    {!operation && !removing && preflight?.readiness === 'needs-release' && <p>{t(
      '将暂停以下空闲会话，安装新版后恢复原会话。运行时临时状态会重置，已有配置和服务开关保持不变。',
      'These idle sessions will pause, then reopen after installation. Runtime-only state resets; saved settings and service switches are kept.')}</p>}
    {!operation && !removing && blocked && !!sessions.length && <p>{t(
      '请按下方原因处理后重新检查。不会强行停止任何任务。',
      'Review the reasons below, then check again. Work will not be forcibly stopped.')}</p>}
    {!operation && pauseRemote && <p>{t(
      '重启受影响的会话，只暂停标记的远程回传。飞书连接和授权保留；暂停期间的消息不会接收，会话恢复后尝试接回。',
      'Affected sessions will restart, and only the marked sessions will pause forwarding. Feishu stays connected and authorized. Input to a paused session is not accepted; forwarding is retried once the session is restored.')}</p>}
    {running && <p>{t('关闭此窗口不会取消操作。', 'Closing this window will not cancel the operation.')}</p>}
    {!!sessions.length && (showAffectedSessions ? sessionList : <CapabilityDisclosure key={`${panel.pluginId}:${panel.intent ?? 'update'}`}
      className="pc-operation-instances" label={<span className="pc-reload-heading">
        <span>{t('运行实例', 'Running instances')}</span><PluginInstanceRing phases={phases} language={language} doneLabel={t('已恢复', 'restored')}/>
        <span key={countLabel} className="lc-instance-count" role="status">{countLabel}</span>
      </span>}>
      {sessionList}</CapabilityDisclosure>)}
    {!operation && preflight && !canWait && <ul className="pc-update-reasons">{[...preflight.changes, ...preflight.blockers.map(code => ({ code }))].map((change, index) =>
      <li key={index}>{'field' in change && typeof change.field === 'string' && change.code !== 'capability-added' && <code>{change.field}: </code>}
        {pluginUpdateChangeText(change.code, zh, 'field' in change && typeof change.field === 'string' ? change.field : undefined)}</li>)}</ul>}
    {operation?.error && <p role="alert">{(removing ? capabilityErrorText : pluginUpdateErrorText)(operation.error, zh)}</p>}
    {!removing && operation?.warnings.includes('capability:plugin-permissions-unavailable') &&
      <p role="alert">{capabilityWarningText('capability:plugin-permissions-unavailable', zh)}</p>}
    {!removing && operation?.warnings.includes('capability:plugin-selection-unavailable') &&
      <p role="alert">{capabilityWarningText('capability:plugin-selection-unavailable', zh)}</p>}
    {removing && operation?.warnings.includes('capability:plugin-storage-incomplete') &&
      <p role="alert">{capabilityWarningText('capability:plugin-storage-incomplete', zh)}</p>}
    {!removing && operation?.frontendStopped && operation.installation !== 'committed' && <p>{operation.installation === 'unknown'
      ? t('后台服务已关闭，更新结果尚未核实。', 'The background service stopped. The update outcome is unverified.')
      : t('后台服务已关闭，插件尚未更新。', 'The background service stopped, but the plugin was not updated.')}</p>}
    {removing && operation?.frontendStopped && operation.installation !== 'committed' && <p>{operation.installation === 'unknown'
      ? t('前端服务已停止，但卸载结果尚未核实。', 'The frontend service stopped, but the removal outcome is unverified.')
      : t('前端服务已停止，但插件未卸载。', 'The frontend service stopped, but the plugin was not uninstalled.')}</p>}
    {panel.error && <p role="alert">{panel.error}</p>}
    {removing && operation?.installation === 'unknown' && <p>{t(
      '暂不能确认卸载结果。请保留现场并核对插件和会话状态，不要重复卸载。',
      'Removal could not be confirmed. Preserve the current state and review the plugin and sessions; do not repeat removal.')}</p>}
    {operation?.installation === 'committed' && operation.sessions.some(item => !pluginUpdateSessionRecovered(item)) &&
      <p>{removing ? t('插件已卸载，但部分会话未恢复。请打开对应会话处理，不要重复卸载。', 'The plugin was removed, but some sessions need recovery. Open those sessions; do not repeat removal.')
        : t('新版已安装，但部分会话未恢复。请从侧栏或「运行实例」打开对应会话，不要重复更新。',
          'The new version is installed, but some sessions need recovery. Open them from the sidebar or Running instances; do not repeat the update.')}</p>}
    {remoteNeedsAttention && <p>{t(
      '远程回传未恢复。请在远程访问中检查对应会话，不必重复插件操作。',
      'Remote forwarding did not resume. Check the affected session in Remote Access; do not repeat the plugin operation.')}</p>}
    <footer><button autoFocus onClick={onClose}>{running || operation ? t('关闭', 'Close') : t('取消', 'Cancel')}</button>
      {!running && !operation && (needsRelease || ready) && <button className={removing ? 'pc-danger-button' : 'primary'} disabled={busy} onClick={() => onApply(cleanup.current?.checked)}>
        {removing ? <Trash2 size={14}/> : <RotateCcw size={14}/>}{closeFrontend && !removing
          ? pauseRemote ? t('关闭服务、暂停回传并更新', 'Close service, pause forwarding and update')
            : needsRelease ? t('关闭服务、释放占用并更新', 'Close service, release sessions and update')
              : t('关闭服务并更新', 'Close service and update')
          : closeFrontend
          ? pauseRemote ? t('关闭服务、暂停回传并卸载', 'Close service, pause forwarding and uninstall')
            : needsRelease ? t('关闭服务、释放占用并卸载', 'Close service, release sessions and uninstall')
              : t('关闭服务并卸载', 'Close service and uninstall')
          : pauseRemote
          ? removing ? t('暂停回传并卸载', 'Pause forwarding and uninstall') : t('暂停回传并更新', 'Pause forwarding and update')
          : removing ? needsRelease ? t('释放占用并卸载', 'Release sessions and uninstall') : t('卸载插件', 'Uninstall plugin')
          : needsRelease ? t('重启相关会话并更新', 'Restart affected sessions and update') : t('安装更新', 'Install update')}</button>}
      {!running && !operation && canWait && <button className="pc-danger-button" disabled={busy} onClick={() => onWait(cleanup.current?.checked)}>
        <Clock size={14}/>{pauseRemote ? t('空闲后暂停回传并卸载', 'Pause forwarding and uninstall when idle')
          : t('空闲后自动卸载', 'Uninstall when idle')}</button>}
      {!running && waiting && onCancelWait && <button disabled={busy} onClick={onCancelWait}>{t('取消卸载', 'Cancel uninstall')}</button>}
      {!running && !waiting && !cancelled && !canWait && !panel.checkUnavailable && (!operation && !needsRelease && !ready
        || operation?.installation === 'unchanged') && <button disabled={busy} onClick={onCheck}>
        <RotateCcw size={14}/>{removing && operation?.frontendStopped ? t('重试卸载', 'Retry uninstall') : t('重新检查', 'Check again')}</button>}
    </footer>
  </dialog>;
}
