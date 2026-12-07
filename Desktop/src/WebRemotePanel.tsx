import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Copy, FileKey2, Globe2, QrCode, RefreshCw, ShieldCheck, Smartphone, Square, Unlink, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { CapabilityDisclosure } from './CapabilitySettings';
import type { DesktopBridge } from './contracts';
import { ScheduledTaskSelect } from './ScheduledTasks';
import type { WebRemoteAction, WebRemoteSnapshot } from './web-remote';
import { androidLanOrigin, androidPairingQr } from './web-remote-android';
import './web-remote.css';

export function WebRemotePanel({ bridge, language }: { bridge: DesktopBridge; language: string }) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [state, setState] = useState<WebRemoteSnapshot>();
  const [selection, setNetwork] = useState<{ id: string; signature: string }>();
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [canSend, setCanSend] = useState(false);
  const [canControl, setCanControl] = useState(false);
  const [canAutoApprove, setCanAutoApprove] = useState(false);
  const [canSchedule, setCanSchedule] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const alive = useRef(true);
  const androidPairingEntry = useRef<HTMLDivElement>(null);
  const accept = (next: WebRemoteSnapshot) => setState(previous => !previous || next.revision >= previous.revision ? next : previous);
  const explain = (error: unknown) => {
    const code = error instanceof Error ? error.message : '';
    const messages: [string, string, string][] = [
      ['invalid-certificate', '证书不可用。请检查有效期、服务端用途、IP SAN 和对应私钥。', 'Check certificate validity, server usage, IP SAN and matching private key.'],
      ['certificate-required', '浏览器访问需要先导入 HTTPS 证书和私钥。', 'Import an HTTPS certificate and key before enabling browser access.'],
      ['certificate-protection-unavailable', '系统无法加密保存私钥。请检查系统凭据服务后重试。', 'The system could not protect the private key. Check the credential service and try again.'],
      ['certificate-storage-failed', '无法读写本机证书。请检查 Desktop 数据目录的权限和磁盘空间。', 'Could not access the local certificate. Check the Desktop profile permissions and available disk space.'],
      ['certificate-generation-failed', '无法生成 Android 局域网证书。请检查系统时间并重试。', 'Could not generate the Android LAN certificate. Check the system clock and try again.'],
      ['network-unavailable', '没有可用的局域网接口，请刷新后重新选择。', 'No eligible LAN interface is available. Refresh and select a network.'],
      ['network-changed', '网络已变化，入口已关闭。请重新检查网络并启用。', 'The network changed. Review the network before enabling access again.'],
      ['certificate-expired', '证书已过期，入口已关闭。请重新启用 Android 访问，或导入有效证书后开启浏览器访问。', 'The certificate expired and access stopped. Enable Android access again, or import a valid certificate for browser access.'],
      ['assets-unavailable', '本机浏览器客户端资源不可用。请检查 Desktop 安装；Android 扫码不受影响。', 'The bundled browser client is unavailable. Check the Desktop installation. Android pairing is unaffected.'],
      ['invalid-scope', '项目目录不可用，请刷新并重新选择。', 'Refresh and select available project directories.'],
      ['expired', '配对申请已过期或失效，请重新配对。', 'The pairing request expired. Pair again.'],
      ['busy', '请等待本机操作完成后重试。', 'Wait for the local operation to finish.'],
    ];
    return messages.find(([key]) => code.includes(`web-remote:${key}`))?.slice(1)[language === 'zh' ? 0 : 1]
      ?? t('操作未完成，请检查网络和证书后重试。', 'The operation failed. Check the network and certificate.');
  };
  useEffect(() => {
    alive.current = true;
    void bridge.webRemoteState().then(next => { if (alive.current) accept(next); })
      .catch(error => { if (alive.current) setError(explain(error)); });
    const off = bridge.onEvent(event => { if (event.type === 'desktop_web_remote' && alive.current) accept(event.state); });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive.current = false; off(); clearInterval(timer); };
  }, [bridge, language]);
  const selectedNetwork = state?.networks.find(network => network.id === selection?.id && network.signature === selection.signature);
  useEffect(() => {
    if (selection && state && !selectedNetwork) setNetwork(undefined);
  }, [state, selectedNetwork, selection]);
  const candidate = state?.candidates[0];
  useEffect(() => { setWorkspaces([]); setReviewed(false); setCanSend(false); setCanControl(false); setCanAutoApprove(false); setCanSchedule(false); }, [candidate?.id]);
  const act = async (action?: WebRemoteAction) => {
    setBusy(true); setError('');
    try {
      const next = action ? await bridge.webRemoteAction(action) : await bridge.webRemoteState();
      if (alive.current) accept(next);
    } catch (error) { if (alive.current) setError(explain(error)); }
    finally { if (alive.current) setBusy(false); }
  };
  const listening = state?.status === 'listening', stopped = state?.status === 'off';
  const androidOnly = state?.androidOnly === true;
  const accessUrl = listening ? state.url : undefined;
  const browserUrl = androidOnly ? undefined : accessUrl;
  const shownNetwork = state?.network ?? selectedNetwork;
  const networkCategory = (category: 'Private' | 'Public') => category === 'Public' ? t('公用', 'Public') : t('专用', 'Private');
  const status = !state ? t('读取中', 'Loading') : listening ? t('已启用', 'Enabled') : stopped ? t('已关闭', 'Off') : t('启动中', 'Starting');
  const pairing = state?.pairing && state.pairing.expiresAt > now ? state.pairing : undefined;
  const androidAvailable = !!accessUrl && androidLanOrigin(accessUrl) && !!state?.certificate;
  const androidQr = androidAvailable && pairing?.client === 'android' && accessUrl && state?.certificate
    ? androidPairingQr(accessUrl, state.certificate.fingerprint, pairing.code) : undefined;
  useLayoutEffect(() => {
    if (androidOnly && androidQr) {
      androidPairingEntry.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }, [androidOnly, androidQr]);
  const pairSeconds = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const start = (client?: 'android') => selectedNetwork && void act({ type: 'start', networkId: selectedNetwork.id,
    networkSignature: selectedNetwork.signature, ...(client ? { client } : {}) });
  return <section className="web-remote-setup" aria-label={t('局域网访问', 'LAN access')}>
    <div className="remote-detail-heading"><div className="remote-channel-name"><Globe2 size={23}/><div>
      <h2>{t('局域网访问', 'LAN access')}</h2><p>{androidOnly ? t('Android App · 自动证书', 'Android app · Automatic certificate')
        : listening ? t('浏览器 · 自备证书', 'Browser · Imported certificate') : t('Android App · 浏览器', 'Android app · Browser')}</p>
    </div></div><span className={`remote-status ${listening ? 'is-online' : ''}`} role="status"><i/>{status}</span></div>
    <section className="web-remote-section">
      <div className="remote-section-heading"><h3>{t('HTTPS 与网络', 'HTTPS and network')}</h3>
        <button className="icon-button" data-tooltip={t('刷新接口', 'Refresh interfaces')} aria-label={t('刷新接口', 'Refresh interfaces')} disabled={busy} onClick={() => void act()}><RefreshCw size={14}/></button></div>
      {(!state || stopped) ? <label><span>{t('局域网接口', 'LAN interface')}</span><ScheduledTaskSelect
        label={t('局域网接口', 'LAN interface')} value={selectedNetwork?.id ?? ''}
        options={[{ id: '', label: t('选择接口', 'Choose an interface') }, ...(state?.networks ?? []).map(network =>
          ({ id: network.id, label: `${network.profileName} · ${networkCategory(network.category)} · ${network.address}/${network.prefixLength}` }))]}
        onChange={id => {
          const network = state?.networks.find(network => network.id === id);
          setNetwork(network ? { id: network.id, signature: network.signature } : undefined);
        }}/></label> : shownNetwork && <dl className="remote-properties web-remote-network"><div>
          <dt>{t('当前网络', 'Current network')}</dt><dd>{shownNetwork.profileName} · {networkCategory(shownNetwork.category)}</dd>
        </div><div><dt>{shownNetwork.name}</dt><dd>{shownNetwork.address}/{shownNetwork.prefixLength}</dd></div></dl>}
      {shownNetwork?.category === 'Public' && <p className="remote-inline-note"><CircleAlert size={14}/>{t('此网络被 Windows 标记为公用。启用时需单独确认，仅用于你信任的网络；无需改为专用网络。', 'Windows marks this network as Public. Enabling requires confirmation for this trusted network only; changing it to Private is not required.')}</p>}
      {state && !state.networks.length && <p className="remote-inline-note"><CircleAlert size={14}/>{t('没有可用的物理局域网 IPv4 接口。请连接可信 Wi-Fi、热点或有线网络后刷新。', 'No eligible physical LAN IPv4 interface. Connect to trusted Wi-Fi, a hotspot or Ethernet, then refresh.')}</p>}
      {stopped && <div className="remote-form-actions">
        <button className="primary" disabled={busy || !selectedNetwork} onClick={() => start('android')}>
          <Smartphone size={14}/>{t('启用 Android 局域网访问', 'Enable Android LAN access')}</button></div>}
      {state && !androidOnly && (stopped || state.certificate) && <CapabilityDisclosure className="web-remote-advanced"
        label={t('高级：浏览器与自备证书', 'Advanced: Browser and custom certificate')}>
        <div className="web-remote-advanced-body">
          <dl className="remote-properties"><div><dt>{t('证书有效期', 'Certificate expiry')}</dt><dd>{state.certificate
            ? new Date(state.certificate.validUntil).toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US') : t('未导入', 'Not imported')}</dd></div>
            {state.certificate && <div><dt>SHA-256</dt><dd><code className="web-remote-fingerprint">{state.certificate.fingerprint}</code></dd></div>}</dl>
          {stopped && <div className="remote-form-actions">
            <button disabled={busy} onClick={() => void act({ type: 'chooseCertificate' })}><FileKey2 size={14}/>{t('导入 PEM 证书与私钥', 'Import PEM certificate and key')}</button>
            <button disabled={busy || !state.certificate || !selectedNetwork} onClick={() => start()}>
              <Globe2 size={14}/>{t('启用浏览器访问', 'Enable browser access')}</button></div>}
        </div>
      </CapabilityDisclosure>}
      {browserUrl && <div className="web-remote-entry">
        <QRCodeSVG className="web-remote-qr" value={browserUrl} size={144} marginSize={4} level="M"
          role="img" aria-label={t('访问地址二维码', 'Access URL QR code')}/>
        <div className="web-remote-address"><h3>{t('浏览器访问', 'Browser access')}</h3>
          <div className="web-remote-url"><code>{browserUrl}</code><button className="icon-button"
            aria-label={t('复制访问地址', 'Copy access URL')} data-tooltip={t('复制访问地址', 'Copy access URL')}
            onClick={() => void bridge.copyText(browserUrl).catch(() => setError(t('复制失败', 'Copy failed')))}><Copy size={14}/></button></div>
        </div>
      </div>}
      {state && !stopped && <div className="remote-form-actions"><button className="remote-danger" onClick={() => void act({ type: 'stop' })}><Square size={14}/>{t('关闭入口并撤销全部设备', 'Stop access and revoke all devices')}</button></div>}
    </section>
    {listening && <section className="web-remote-section">
      <div className="remote-section-heading web-remote-pair-heading"><h3>{t('设备配对', 'Device pairing')}</h3>
        <div className="remote-form-actions">
          {!androidOnly && <button disabled={busy || !!candidate} onClick={() => void act({ type: 'armPairing' })}><RefreshCw size={14}/>{t('生成配对码', 'Generate pairing code')}</button>}
          {androidAvailable && <button disabled={busy || !!candidate} onClick={() => void act({ type: 'armPairing', client: 'android' })}>
            <QrCode size={14}/>{t('生成 Android 配对码', 'Generate Android QR')}</button>}
        </div></div>
      {pairing?.client !== 'android' && pairing && <div className="remote-binding-code"><code>{pairing.code}</code><small>{pairSeconds}s</small></div>}
      {androidQr && <div className="web-remote-entry" ref={androidPairingEntry}>
        <QRCodeSVG className="web-remote-qr" value={androidQr} size={176} marginSize={4} level="M"
          role="img" aria-label={t('Android App 配对二维码', 'Android app pairing QR code')}/>
        <div className="web-remote-address"><h3>{t('Android App 配对', 'Pair Android app')}</h3>
          <p className="remote-inline-note">{t('在电脑上批准', 'Approve on this computer')} · {pairSeconds}s</p></div>
      </div>}
      {candidate && <div className="web-remote-candidate">
        <div className="remote-section-heading"><strong dir="auto">{candidate.name}</strong><span>{candidate.address}</span></div>
        {candidate.approved ? <p className="remote-inline-note" role="status">{t('已在本机批准，等待设备领取授权。', 'Approved locally. Waiting for the device to claim access.')}</p>
          : candidate.workspaceAccess ? <p className="remote-inline-note">{candidate.client === 'android' ? t(
            '此设备可访问整个工作台，包括之后新增的项目。可发送消息、处理审批与提问、停止任务和管理定时任务；不会更改会话原有的权限。',
            'This device can access the entire workspace, including future projects. It can send messages, answer approvals and questions, stop tasks, and manage schedules. Existing chat permissions stay unchanged.') : t(
            '此设备可访问整个工作台，包括独立会话和之后新增的项目。可向符合条件的 Ask 会话发送消息、处理审批与提问、停止当前任务。会话权限不变。',
            'This device can access the entire workspace, including independent chats and future projects. It can send to eligible Ask chats, handle approvals and questions, and stop eligible turns. Chat permissions stay unchanged.')}</p>
          : <><fieldset className="remote-scope"><legend>{t('允许读取的项目', 'Projects allowed to be read')} · {workspaces.length} / 20</legend>
          {state.projects.map(project => <label key={project.workspace}><input type="checkbox" checked={workspaces.includes(project.workspace)}
            disabled={!workspaces.includes(project.workspace) && workspaces.length >= 20}
            onChange={event => setWorkspaces(previous => event.target.checked ? [...previous, project.workspace] : previous.filter(value => value !== project.workspace))}/>
            <span>{project.name}<small>{project.workspace}</small></span></label>)}</fieldset>
        <label className="checkbox"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)}/>
          <span>{candidate.client === 'android'
            ? t('确认是我刚扫码的 Android 设备。允许读取所选项目的会话、用量和定时任务，不读取附件或任意文件。', 'This is the Android device I just paired. Allow it to read chats, usage and scheduled tasks for the selected projects, not attachments or arbitrary files.')
            : t('已在手机核对 HTTPS 证书指纹并建立信任。此次授权读取所选项目的会话正文、工具过程摘要、任务清单及本轮已记录的变更片段，不读取附件或任意文件。', 'I verified and trusted the HTTPS certificate. This grants access to the selected projects’ conversation text, tool summaries, task plans and recorded edit excerpts, not attachments or arbitrary files.')}</span></label>
        {(candidate.client !== 'android' || candidate.workbench) && <>
        <label className="checkbox"><input type="checkbox" checked={canSend} onChange={event => {
          setCanSend(event.target.checked); if (!event.target.checked) setCanAutoApprove(false);
        }}/>
          <span>{candidate.workbench
            ? t('允许发送文本（Beta）。可新建会话或继续所选项目的空闲会话。', 'Allow text sending (Beta). Start or continue idle conversations in the selected projects.')
            : t('允许发送文本（Beta）。可在获准的已登记项目中发送首条消息并新建 Ask 会话，或向本机已打开且空闲的 Ask 会话发送。', 'Allow text sending (Beta). A first message can create an Ask session in an approved registered project. Existing sessions must be open and idle in Ask.')}</span></label>
        {candidate.workbench && canSend && <label className="checkbox"><input type="checkbox" checked={canAutoApprove}
          onChange={event => setCanAutoApprove(event.target.checked)}/>
          <span>{t('允许使用「代我批准」。常规操作可自动执行，风险操作仍需确认。不会授权完全访问。', 'Allow Approve for Me. Routine actions can run automatically; risky actions still require consent. Full Access is not granted.')}</span></label>}
        <label className="checkbox"><input type="checkbox" checked={canControl} onChange={event => setCanControl(event.target.checked)}/>
          <span>{t('允许接手任务（Beta）。此设备可处理所选项目中的工具审批、提问、计划和可停止的当前轮次。批准可能在本机执行命令或修改文件。', 'Allow task takeover (Beta). This device can handle tool approvals, questions, plans and eligible stops in the selected projects. Approval can execute commands or change files on this computer.')}</span></label></>}</>}
        {!candidate.approved && !candidate.workspaceAccess && candidate.scheduleGrantAvailable && <label className="checkbox">
          <input type="checkbox" checked={canSchedule} onChange={event => setCanSchedule(event.target.checked)}/>
          <span>{t('允许管理定时任务（Beta）。可在获准项目的在线宿主中创建、编辑、暂停、恢复或删除任务。任务到时沿用宿主账户、模型和权限，可能在本机执行操作并产生用量。不会启动离线宿主或授权完全访问。', 'Allow schedule management (Beta). Create, edit, pause, resume or delete jobs on eligible online hosts. Scheduled runs use the host account, model and permissions, may act locally and may incur usage. This does not start offline hosts or grant Full Access.')}</span>
        </label>}
        <div className="remote-form-actions"><button onClick={() => void act({ type: 'reject', candidateId: candidate.id })}><X size={14}/>{candidate.approved ? t('撤销申请', 'Revoke request') : t('拒绝', 'Reject')}</button>
          {!candidate.approved && <button className="primary"
            disabled={busy || candidate.expiresAt <= now || !candidate.workspaceAccess && (!reviewed || !workspaces.length)}
            onClick={() => void act(candidate.workspaceAccess ? { type: candidate.client === 'android' ? 'approveAndroidWorkspace' : 'approveBrowserWorkspace', candidateId: candidate.id }
              : { type: 'approve', candidateId: candidate.id, workspaces, tlsReviewed: true,
              canSend, canControl, ...(candidate.workbench && canSend && canAutoApprove ? { canAutoApprove: true } : {}),
              ...(candidate.scheduleGrantAvailable && canSchedule ? { canSchedule: true } : {}) })}><ShieldCheck size={14}/>
            {candidate.workspaceAccess ? t('连接此设备', 'Connect this device') : t('确认授权', 'Authorize device')}</button>}</div>
      </div>}
      {!candidate && !pairing && <p className="remote-inline-note">{t('暂无待确认申请', 'No pending pairing requests')}</p>}
    </section>}
    {!!state?.devices.length && <section className="web-remote-section"><div className="remote-section-heading"><h3>{t('已授权设备', 'Authorized devices')}</h3><ShieldCheck size={16}/></div>
      {state.devices.map(device => <div className="remote-authorized-row" key={device.id}><Check size={16}/><div className="remote-authorized-info">
        <strong dir="auto">{device.name}</strong><small>{device.workspaceAccess ? `${device.address} · ${t('整个工作台', 'Entire workspace')}` : [device.address, `${device.workspaces.length} ${t('个项目', 'projects')}`,
          device.canSend && t('可发送文本', 'Can send text'), device.canControl && t('可接手任务', 'Can take over tasks'),
          device.canSchedule && t('可管理定时任务', 'Can manage schedules'), device.canAutoApprove && t('可使用代我批准', 'Approve for Me allowed'),
          !device.canSend && !device.canControl && !device.canSchedule && t('只读', 'Read-only')].filter(Boolean).join(' · ')}</small></div>
        <button onClick={() => void act({ type: 'revoke', deviceId: device.id })}><Unlink size={14}/>{t('撤销', 'Revoke')}</button></div>)}</section>}
    {state?.error && <p className="remote-stage-error" role="alert">{explain(new Error(`web-remote:${state.error}`))}</p>}
    {error && <p className="remote-stage-error" role="alert">{error}</p>}
  </section>;
}
