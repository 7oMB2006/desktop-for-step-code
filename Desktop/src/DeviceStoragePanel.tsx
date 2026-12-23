import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Bot, BrushCleaning, Check, ChevronRight, CircleAlert, FileWarning, FolderCog, RotateCcw,
  FolderOpen, Globe, HardDrive, Image, Info, Layers, RotateCw, type LucideIcon } from 'lucide-react';
import { IconButton } from './IconButton';
import { PageLoadingState } from './PageLoadingState';
import { WorkbenchHeading } from './WorkbenchHeading';
import { ScrollThumb } from './ConversationScrollThumb';
import { capabilityErrorText } from './capability-errors';
import { storageLocations, type StorageLocation, type StorageLocations } from './device-storage';
import { deviceStorageCleanupIds, type DeviceStorageAreaId, type DeviceStorageCleanupId,
  type DeviceStorageCleanupResult, type DeviceStorageFolderId, type DeviceStorageFolderResult,
  type DeviceStorageMeasure, type DeviceStorageSnapshot } from './device-storage';
import './device-storage.css';

type Translate = (zh: string, en: string) => string;

const sizeUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
const areaGroups = [
  { id: 'install', label: ['应用与 Harness', 'App and Harness'], areas: ['app', 'runtime'] },
  { id: 'conversations', label: ['会话与工作区', 'Chats and workspaces'], areas: ['sessions', 'workspaces', 'worktrees', 'workers'] },
  { id: 'plugins', label: ['插件', 'Plugins'], areas: ['plugins'] },
  { id: 'other', label: ['其他', 'Other'], areas: ['runtime-cache', 'updates', 'other'] },
] as const satisfies readonly { id: string; label: readonly [string, string]; areas: readonly DeviceStorageAreaId[] }[];
const cleanupIcons: Record<DeviceStorageCleanupId, LucideIcon> = {
  'image-previews': Image, 'browser-personal': Globe, 'browser-agent': Bot, 'crash-logs': FileWarning,
};

function sizeParts(bytes: number, language: string) {
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < sizeUnits.length - 1) { value /= 1024; unit++; }
  return { amount: value.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US', { maximumFractionDigits: unit ? 1 : 0 }),
    unit: sizeUnits[unit] };
}

function formatSize(bytes: number, language: string) {
  const { amount, unit } = sizeParts(bytes, language);
  return `${amount} ${unit}`;
}

function sumMeasures(measures: readonly DeviceStorageMeasure[]): DeviceStorageMeasure {
  let bytes: number | null = null;
  let limited = false;
  for (const measure of measures) {
    if (measure.bytes !== null) bytes = (bytes ?? 0) + measure.bytes;
    limited ||= measure.limited;
  }
  return { bytes, limited };
}

function measuredBytes({ bytes, limited }: DeviceStorageMeasure) {
  return limited && bytes === 0 ? null : bytes;
}

function StorageSize({ measure, language, t }: { measure: DeviceStorageMeasure; language: string; t: Translate }) {
  const bytes = measuredBytes(measure);
  return <span className="device-storage-size" data-measured={bytes !== null}>
    {bytes !== null ? formatSize(bytes, language)
      : measure.bytes === null ? t('暂无法统计', 'Unavailable') : null}
    {measure.bytes !== null && measure.limited && <small>{t('部分统计', 'Partial')}</small>}
  </span>;
}

function CleanupSubtotal({ measure, language, t }: { measure: DeviceStorageMeasure; language: string; t: Translate }) {
  const bytes = measuredBytes(measure);
  return <small className="device-storage-cleanup-subtotal">
    {bytes !== null ? <>
      <span>{measure.limited ? t('部分统计', 'Partial') : t('合计占用', 'Combined size')}</span>
      <strong>{formatSize(bytes, language)}</strong>
    </> : measure.bytes === null ? t('暂无法统计', 'Unavailable') : t('部分统计', 'Partial')}
  </small>;
}

function StorageOverview({ areas, language, t }: { areas: DeviceStorageSnapshot['areas']; language: string; t: Translate }) {
  const appExcluded = areas.app.bytes === null && !areas.app.limited;
  const groups = areaGroups.map(({ id, label: [zh, en], areas: ids }) =>
    ({ id, label: id === 'install' && appExcluded ? t('内置 Harness', 'Bundled Harness') : t(zh, en),
      measure: sumMeasures(ids.map(area => areas[area])) }));
  const total = sumMeasures(groups.map(group => group.measure));
  const bytes = total.bytes ?? 0;
  const measured = measuredBytes(total);
  const value = measured !== null ? sizeParts(measured, language) : null;
  return <section className="device-storage-summary" aria-label={t('本机应用占用', 'Local app storage')}>
    <div className="device-storage-total">
      <div className="device-storage-total-caption">
        <span>{total.limited || appExcluded ? t('已统计占用', 'Measured storage') : t('本机应用占用', 'Local app storage')}</span>
        <small className="device-storage-estimate"><Info size={13} aria-hidden="true"/>
          {total.limited ? t('部分项目未完整统计', 'Some items could not be fully measured')
            : t('按文件大小估算', 'Estimated file sizes')}
        </small>
      </div>
      <strong data-measured={Boolean(value)}>{value
        ? <>{value.amount} <span>{value.unit}</span></>
        : t('暂无法统计', 'Unavailable')}</strong>
    </div>
    <div className="device-storage-meter" aria-hidden="true">{bytes > 0 && groups.map(({ id, measure }) =>
      measure.bytes !== null && measure.bytes > 0
        ? <span key={id} data-category={id} style={{ flexBasis: `${measure.bytes / bytes * 100}%` }}/>
        : null)}</div>
    <ul className="device-storage-legend">{groups.map(({ id, label, measure }) => <li key={id}>
      <i className="device-storage-swatch" data-category={id} aria-hidden="true"/>
      <span className="device-storage-legend-label">{label}</span>
      <StorageSize measure={measure} language={language} t={t}/>
    </li>)}</ul>
  </section>;
}

function FolderShortcut({ id, label, t }: { id: DeviceStorageFolderId; label: string; t: Translate }) {
  const [status, setStatus] = useState<DeviceStorageFolderResult | 'opening'>();
  const opening = status === 'opening';
  const action = id === 'crash-logs' ? t('打开日志目录', 'Open logs folder') : t('打开文件夹', 'Open folder');
  const failure = status === 'unavailable' ? t('文件夹不可用，请刷新后重试。', 'Folder is unavailable. Refresh and try again.')
    : status === 'failed' ? t('无法打开文件夹，请重试。', 'Could not open the folder. Try again.') : null;
  const open = async () => {
    if (opening) return;
    setStatus('opening');
    try { setStatus(await window.desktop!.openDeviceStorageFolder(id)); }
    catch { setStatus('failed'); }
  };
  return <>
    <IconButton title={action} className="icon-button device-storage-folder" data-storage-folder={id}
      aria-label={`${action}${t('：', ': ')}${label}`}
      aria-disabled={opening} onClick={() => void open()}><FolderOpen size={15} aria-hidden="true"/></IconButton>
    {failure && <div className="device-storage-result" data-status="failed" role="alert">
      <CircleAlert size={13} aria-hidden="true"/>{failure}
    </div>}
  </>;
}

function CleanupRow({ id, label, detail, measure, language, t, folder, confirming, busy, blocked, outcome, onOpen, onCancel, onClear }: {
  id: DeviceStorageCleanupId; label: string; detail: string; measure: DeviceStorageMeasure; language: string; t: Translate;
  folder?: DeviceStorageFolderId;
  confirming: boolean; busy: boolean; blocked: boolean; outcome?: DeviceStorageCleanupResult;
  onOpen: (trigger: HTMLButtonElement) => void; onCancel: () => void; onClear: () => void;
}) {
  const labelId = useId();
  const confirmId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const RowIcon = cleanupIcons[id];
  useLayoutEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);
  const disabled = blocked || !measure.bytes;
  const message = outcome?.status === 'cleared'
    ? outcome.removedBytes ? t(`已清理约 ${formatSize(outcome.removedBytes, language)}`, `Cleared about ${formatSize(outcome.removedBytes, language)}`)
      : t('已清理', 'Cleared')
    : outcome?.status === 'partial' ? (outcome.remaining.bytes ?? 0) > 0
      ? t('清理后仍有占用。', 'Some storage remains after cleanup.')
      : t('未能确认是否已全部清除。', 'Could not confirm that all data was cleared.')
    : outcome ? t('未能确认清理完成，请刷新后重试。', 'Cleanup could not be confirmed. Refresh and try again.') : '';
  return <li className="device-storage-row" data-storage-cleanup={id} data-confirming={confirming}>
    <span className="workbench-item-mark" aria-hidden="true"><RowIcon size={16}/></span>
    <div className="device-storage-row-label"><span id={labelId}>{label}</span><small>{detail}</small></div>
    <StorageSize measure={measure} language={language} t={t}/>
    {folder && <FolderShortcut id={folder} label={label} t={t}/>}
    <button type="button" className="device-storage-action" aria-disabled={disabled} tabIndex={disabled ? -1 : undefined}
      aria-describedby={labelId} aria-expanded={confirming} aria-controls={confirming ? confirmId : undefined} onClick={event => {
        if (!disabled) { if (confirming) onCancel(); else onOpen(event.currentTarget); }
      }}>
      {busy ? t('清理中…', 'Clearing...') : t('清理', 'Clear')}
    </button>
    {confirming && <div id={confirmId} className="device-storage-confirm" role="group" aria-labelledby={labelId}>
      <span><CircleAlert size={14} aria-hidden="true"/>{t('确定清理此项？', 'Clear this item?')}</span>
      <div>
        <button ref={cancel} type="button" className="device-storage-action" onClick={onCancel}>{t('取消', 'Cancel')}</button>
        <button type="button" className="device-storage-action is-destructive" onClick={onClear}>{t('确认清理', 'Clear item')}</button>
      </div>
    </div>}
    <div className="device-storage-result" data-status={outcome?.status} role="status">
      {message && <>{outcome?.status === 'cleared' ? <Check size={13} aria-hidden="true"/>
        : <CircleAlert size={13} aria-hidden="true"/>}{message}</>}
    </div>
  </li>;
}

export function DeviceStoragePanel({ language, focusRequest, onBack, onManagePlugins, ledger, ledgerOpen, onLedger }: {
  ledger: React.ReactNode; ledgerOpen: boolean; onLedger: (open: boolean) => void;
  language: string; focusRequest: number; onBack: () => void; onManagePlugins: () => void;
}) {
  const zh = language === 'zh';
  const t: Translate = (chinese, english) => zh ? chinese : english;
  const title = t('设备存储', 'Device storage');
  const cleanupHeadingId = useId();
  const breakdownHeadingId = useId();
  const scrollId = useId();
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const alive = useRef(false);
  const scanGeneration = useRef(0);
  const operation = useRef(false);
  const confirmationTrigger = useRef<HTMLButtonElement>(null);
  const [snapshot, setSnapshot] = useState<DeviceStorageSnapshot>();
  const [locations, setLocations] = useState<StorageLocations>();
  const [locationError, setLocationError] = useState('');
  const [changing, setChanging] = useState(false);
  const [scanning, setScanning] = useState(true);
  const [scanFailed, setScanFailed] = useState(false);
  const [confirming, setConfirming] = useState<DeviceStorageCleanupId>();
  const [busyItem, setBusyItem] = useState<DeviceStorageCleanupId>();
  const [outcomes, setOutcomes] = useState<Partial<Record<DeviceStorageCleanupId, DeviceStorageCleanupResult>>>({});

  const refresh = useCallback(async () => {
    const generation = ++scanGeneration.current;
    setScanning(true);
    setScanFailed(false);
    try {
      const [value, paths] = await Promise.all([window.desktop!.deviceStorage(),
        window.desktop!.deviceStorageLocations().catch(() => undefined)]);
      if (generation === scanGeneration.current) {
        setSnapshot(value);
        setLocations(paths);
      }
    } catch {
      if (generation === scanGeneration.current) setScanFailed(true);
    } finally {
      if (generation === scanGeneration.current) setScanning(false);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!ledgerOpen) void refresh();
    return () => { alive.current = false; scanGeneration.current++; };
  }, [refresh, ledgerOpen]);
  // Let the closing settings dialog restore focus before moving it to this view.
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [focusRequest, ledgerOpen]);

  const goBack = () => {
    if (ledgerOpen) { onLedger(false); return; }
    const settingsButton = document.querySelector<HTMLButtonElement>('.sidebar-settings');
    const target = settingsButton?.getClientRects().length && !settingsButton.disabled && !settingsButton.closest('[hidden], [inert]')
      ? settingsButton : document.querySelector<HTMLButtonElement>('.window-sidebar-toggle');
    target?.focus({ preventScroll: true });
    onBack();
  };

  const closeConfirmation = (restoreFocus: boolean) => {
    if (restoreFocus) confirmationTrigger.current?.focus();
    confirmationTrigger.current = null;
    setConfirming(undefined);
  };

  const clear = async (id: DeviceStorageCleanupId) => {
    if (confirming !== id || scanning || operation.current) return;
    operation.current = true;
    closeConfirmation(true);
    setBusyItem(id);
    setOutcomes(current => ({ ...current, [id]: undefined }));
    let outcome: DeviceStorageCleanupResult;
    try {
      outcome = await window.desktop!.clearDeviceStorage(id);
    } catch {
      outcome = { status: 'failed', removedBytes: null, remaining: { bytes: null, limited: true } };
    }
    if (!alive.current) return;
    setSnapshot(current => current && { ...current, cleanups: { ...current.cleanups, [id]: outcome.remaining } });
    await refresh();
    if (!alive.current) return;
    setOutcomes(current => ({ ...current, [id]: outcome }));
    setBusyItem(undefined);
    operation.current = false;
  };

  const areaInfo = {
    app: [t('应用本体', 'Desktop app'), t('安装目录，不含内置 Harness', 'Install folder, excluding the bundled Harness')],
    runtime: [t('内置 Harness', 'Bundled Harness'), t('Step Code 运行时及依赖', 'Step Code runtime and dependencies')],
    sessions: [t('会话', 'Conversations'), t('本机历史记录', 'Local conversation history')],
    workers: [t('天工·百工', 'DFSC Workers'), t('本机派工数据与托管目录，包含所有账号', 'Local dispatch data and managed folders across accounts')],
    plugins: [t('插件', 'Plugins'), t('已安装插件和本地市场', 'Installed plugins and local marketplaces')],
    workspaces: [t('独立工作区', 'Independent workspaces'), t('应用创建的独立会话目录', 'Folders created for independent conversations')],
    worktrees: [t('Git 工作树', 'Git worktrees'), t('仅统计 DFSC 托管的任务目录', 'DFSC-managed task folders only')],
    'runtime-cache': [t('运行时编译缓存', 'Runtime compile cache'), t('Step Code 运行中的编译缓存', 'Compilation files used by Step Code')],
    updates: [t('更新下载', 'Update downloads'), t('应用更新器管理的文件', 'Files managed by the updater')],
    other: [t('其他应用数据', 'Other app data'), t('配置、浏览器数据与其他缓存', 'Settings, browser data, and other caches')],
  } as const;
  const cleanupInfo = {
    'image-previews': [t('图片预览缓存', 'Image preview cache'), t('仅清除预览副本，保留会话附件。', 'Preview copies only. Attachments are kept.')],
    'browser-personal': [t('我的浏览器缓存', 'My browser cache'), t('仅清网页缓存，保留登录与站点数据。', 'Web cache only. Keeps sign-ins and site data.')],
    'browser-agent': [t('Agent 专用浏览器缓存', 'Agent browser cache'), t('仅清网页缓存，保留登录与站点数据。', 'Web cache only. Keeps sign-ins and site data.')],
    'crash-logs': [t('旧崩溃日志', 'Old crash logs'), t('仅超过 7 天的崩溃日志。', 'Crash logs older than seven days.')],
  } as const;
  const updateTime = snapshot && new Date(snapshot.scannedAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  const blocked = Boolean(scanning || busyItem || scanFailed || changing);
  const locationLabels: Record<StorageLocation, string> = {
    app: t('应用安装目录', 'App installation'), profile: t('用户数据', 'User data'),
    'local-plugins': t('本地插件目录', 'Local plugin folder'), installed: t('已安装插件', 'Installed plugins'),
    markets: t('市场快照', 'Marketplace snapshots'), sessions: areaInfo.sessions[0],
    workspaces: areaInfo.workspaces[0], worktrees: areaInfo.worktrees[0],
  };
  const changeDirectory = async (mode: 'choose-directory' | 'reset-directory') => {
    if (operation.current || blocked) return;
    operation.current = true;
    closeConfirmation(false);
    setChanging(true);
    setLocationError('');
    try {
      await window.desktop!.capabilityMutate({ action: 'marketplace-local', mode });
      if (alive.current) await refresh();
    } catch (error) { setLocationError(capabilityErrorText(error, zh)); }
    finally { operation.current = false; setChanging(false); }
  };
  const openLocation = async (id: StorageLocation) => {
    setLocationError('');
    if (await window.desktop!.openStorageLocation(id).catch(() => 'failed') !== 'opened')
      setLocationError(t('无法打开目录，请刷新后重试。', 'Could not open this folder. Refresh and try again.'));
  };
  // The current row can contain a newer measurement until the post-cleanup scan finishes.
  const cleanupSubtotal = snapshot && !busyItem && !scanFailed
    ? sumMeasures(deviceStorageCleanupIds.map(id => snapshot.cleanups[id])) : undefined;
  const refreshLabel = t('刷新存储统计', 'Refresh storage');
  const initialScan = scanning && !snapshot;

  return <section ref={panel} className="device-storage-panel workbench-surface" tabIndex={-1} aria-label={title} onKeyDown={event => {
    if (!event.defaultPrevented && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (confirming) {
        event.stopPropagation();
        closeConfirmation(true);
      } else goBack();
    }
  }}>
    {ledgerOpen ? <>
      <WorkbenchHeading title={t('派工账本', 'Dispatch ledger')} icon={Layers}
        backLabel={t('返回设备存储', 'Back to device storage')} onBack={goBack}/>
      <div className="workbench-scroll device-storage-scroll">
        <section className="workbench-column worker-panel worker-storage">
          <h3>{t('当前账号的派工账本', 'Dispatch ledger for this account')}</h3>
          {ledger || <p role="status">{t('账本不可用', 'Ledger unavailable')}</p>}
        </section>
      </div>
    </> : <>
    <WorkbenchHeading title={title} icon={HardDrive} backLabel={t('返回会话', 'Back to conversation')} onBack={goBack}>
      <div className="workbench-actions device-storage-scan">
        {!initialScan && <span role="status">{scanning ? t('正在统计…', 'Scanning...') : !scanFailed && updateTime ? t(`更新于 ${updateTime}`, `Updated at ${updateTime}`) : null}</span>}
        <IconButton title={refreshLabel} data-scanning={scanning && !initialScan}
          aria-disabled={scanning || Boolean(busyItem) || changing} onClick={() => {
            if (!scanning && !operation.current) { setLocationError(''); closeConfirmation(false); void refresh(); }
          }}><RotateCw size={15} aria-hidden="true"/></IconButton>
      </div>
    </WorkbenchHeading>
    <PageLoadingState pending={initialScan} message={t('正在统计设备存储占用…', 'Scanning device storage...')}>
      <div className="workbench-scroll-frame">
      <div ref={scroll} id={scrollId} className="device-storage-scroll workbench-scroll">
        <div className="device-storage-content workbench-column">
        {scanFailed && <div role="alert" className="device-storage-error"><CircleAlert size={15} aria-hidden="true"/>
          {snapshot ? t('刷新失败，当前显示上次统计。', 'Refresh failed. Showing the previous scan.')
            : t('暂时无法读取存储占用。', 'Unable to read device storage.')}
        </div>}
        {snapshot && <>
          <StorageOverview areas={snapshot.areas} language={language} t={t}/>
          <div className="device-storage-sections">
            <section className="device-storage-section" aria-labelledby={cleanupHeadingId}>
              <div className="device-storage-section-heading">
                <BrushCleaning size={16} aria-hidden="true"/>
                <h2 id={cleanupHeadingId}>{t('可清理项目', 'Cleanup items')}</h2>
                {cleanupSubtotal && <CleanupSubtotal measure={cleanupSubtotal} language={language} t={t}/>}
              </div>
              <ul className="workbench-list">{deviceStorageCleanupIds.map(id => <CleanupRow key={id} id={id}
                label={cleanupInfo[id][0]} detail={cleanupInfo[id][1]} measure={snapshot.cleanups[id]}
                folder={snapshot.folders.find(folder => folder === id)}
                language={language} t={t} confirming={confirming === id} busy={busyItem === id} blocked={blocked} outcome={outcomes[id]}
                onOpen={trigger => { confirmationTrigger.current = trigger; setConfirming(id); }}
                onCancel={() => closeConfirmation(true)} onClear={() => { void clear(id); }}/>)}</ul>
              <section className="storage-locations" aria-label={t('存储位置', 'Storage locations')}>
                <div className="device-storage-section-heading"><FolderCog size={16} aria-hidden="true"/>
                  <h2>{t('存储位置', 'Storage locations')}</h2></div>
                {(!locations || locationError) && <div role="alert" className="device-storage-error">
                  {locationError || t('无法读取存储位置。', 'Storage locations unavailable.')}</div>}
                {storageLocations.map(id => {
                  const location = locations?.[id];
                  if (!location) return null;
                  const open = t(`打开目录：${locationLabels[id]}`, `Open folder: ${locationLabels[id]}`);
                  const reset = t('恢复默认目录', 'Restore default folder');
                  return <div key={id} className="storage-location" data-location={id}>
                    <div><strong>{locationLabels[id]}</strong><bdi dir="auto">{location.path}</bdi></div>
                    {id === 'local-plugins' && <>
                      <button type="button" disabled={blocked} onClick={() => void changeDirectory('choose-directory')}>
                        {t('更改', 'Change')}</button>
                      {location.custom && <IconButton title={reset}
                        disabled={blocked} onClick={() => void changeDirectory('reset-directory')}><RotateCcw size={15}/></IconButton>}
                    </>}
                    {location.available && <IconButton title={open}
                      disabled={changing} onClick={() => void openLocation(id)}><FolderOpen size={15}/></IconButton>}
                    {id === 'local-plugins' && <small>{t('更改后重新扫描并关闭自动监听，不移动原文件。',
                      'Changing folders rescans the source and stops watching. Original files stay in place.')}</small>}
                  </div>;
                })}
              </section>
            </section>
            <section className="device-storage-section device-storage-breakdown" aria-labelledby={breakdownHeadingId}>
              <div className="device-storage-section-heading"><Layers size={16} aria-hidden="true"/>
                <h2 id={breakdownHeadingId}>{t('占用明细', 'Usage breakdown')}</h2></div>
              <ul className="workbench-list">{areaGroups.flatMap(({ id: category, areas }) => areas.map((id, index) => {
                const folder = snapshot.folders.find(folder => folder === id);
                return <li key={id} className="device-storage-row" data-storage-area={id}
                  data-storage-group-start={index === 0 || undefined}>
                  <i className="device-storage-swatch" data-category={category} aria-hidden="true"/>
                  <div className="device-storage-row-label"><span>{areaInfo[id][0]}</span><small>{areaInfo[id][1]}</small></div>
                  {id === 'app' && snapshot.areas.app.bytes === null && !snapshot.areas.app.limited
                    ? <span className="device-storage-size" data-measured="false">{t('未打包，不计入总量', 'Not packaged (excluded)')}</span>
                    : <StorageSize measure={snapshot.areas[id]} language={language} t={t}/>}
                  {folder && <FolderShortcut id={folder} label={areaInfo[id][0]} t={t}/>}
                  {id === 'workers' && ledger && <button type="button" disabled={blocked}
                    className="device-storage-action device-storage-manage" onClick={() => { closeConfirmation(false); onLedger(true); }}>
                    {t('派工账本', 'Dispatch ledger')}<ChevronRight size={13} aria-hidden="true"/>
                  </button>}
                  {id === 'plugins' && <button type="button" className="device-storage-action device-storage-manage" onClick={onManagePlugins}>
                    {t('管理插件', 'Manage plugins')}<ChevronRight size={13} aria-hidden="true"/>
                  </button>}
                </li>;
              }))}</ul>
            </section>
          </div>
        </>}
        </div>
      </div>
      <ScrollThumb scrollRef={scroll} scrollId={scrollId} className="workbench-scroll-thumb"
        language={zh ? 'zh' : 'en'} label={t('滚动设备存储', 'Scroll device storage')}
        messageCount={0} contentSelector=".device-storage-content"/>
      </div>
    </PageLoadingState>
    </>}
  </section>;
}
