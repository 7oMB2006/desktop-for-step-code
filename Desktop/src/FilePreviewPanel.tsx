import { lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Code2, Copy, FileText, Film, FolderOpen, Image as ImageIcon, ImageOff, Minus, Music, Plus, RefreshCw, Repeat1, RotateCcw, RotateCw, Scan, Table2, WrapText, X } from 'lucide-react';
import { AppMenu } from './AppMenu';
import Markdown from 'react-markdown';
import hljs from 'highlight.js/lib/common';
import { messageRemarkPlugins, messageRehypePlugins } from './markdown-math';
import { MessageLink } from './MessageLink';
import { FileOpeningContext, FileOpenButton } from './FileOpening';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { RightPanelWidthControl, type RightPanelWidth } from './RightPanelWidthControl';
import { FilePreviewTable } from './FilePreviewTable';
import { DocxPreview } from './file-preview-document';
import type { FilePreviewData, FilePreviewDropIssue } from './contracts';
import { createPreviewWheelZoom, FILE_PREVIEW_ZOOM_LEVELS, newPreviewReading, previewTabPathHint, previewZoomAction, stepPreviewZoom, type FilePreviewReading, type FilePreviewTab } from './file-preview-interaction';
import { pastedTextName } from './PastedTextAttachment';
import './file-preview-panel.css';

const FilePreviewPdf = lazy(() => import('./FilePreviewPdf'));

type PanelProps = {
  file?: FilePreviewData; open: boolean; replaced: boolean; overlay: boolean; expanded: boolean; language: 'zh' | 'en';
  owner: string; tabs: FilePreviewTab[]; active?: string; loading?: boolean; loadError?: string;
  onSelectTab: (tab: FilePreviewTab) => Promise<void>; onCloseTab: (key: string) => void;
  dropIssues?: FilePreviewDropIssue[]; clearDropIssues: () => void;
  width: 'standard' | 'wide'; onWidthChange: (value: 'standard' | 'wide') => void;
  onClose: () => void; onToggleExpanded: () => void; onError: (error: string) => void;
  remote?: { browse(): void; refresh(file: FilePreviewData): Promise<void>; picker?: ReactNode;
    memory: { readings: Map<string, FilePreviewReading>; zoom: number } };
};
type Translate = (cn: string, en: string) => string;

export function FilePreviewPanel(props: PanelProps) {
  const { open, replaced, overlay, expanded, language, width, onWidthChange, onClose, onToggleExpanded, onError } = props;
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  const chooseWidth = (value: RightPanelWidth) => {
    if (value !== 'fullscreen') onWidthChange(value);
    if ((value === 'fullscreen') !== expanded) onToggleExpanded();
  };
  return <div className={`file-preview-track${open ? ' is-open' : ''}${!open && present ? ' is-closing' : ''}${width === 'wide' ? ' is-wide' : ''}${overlay ? ' is-overlay' : ''}${replaced ? ' is-replaced' : ''}`}>
    <FilePreviewSurface key={props.owner} {...props} present={present} chooseWidth={chooseWidth}/>
  </div>;
}

function FilePreviewSurface({ file, tabs, active, open, present, replaced, expanded, language, width, chooseWidth,
  onClose, onToggleExpanded, onError, onSelectTab, onCloseTab, loading, loadError, dropIssues, clearDropIssues, remote }:
  PanelProps & { present: boolean; chooseWidth: (value: RightPanelWidth) => void }) {
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(remote?.memory.zoom ?? 100);
  useLayoutEffect(() => { if (remote) remote.memory.zoom = zoom; }, [remote?.memory, zoom]);
  const [dragging, setDragging] = useState(false);
  const [svgSource, setSvgSource] = useState(false);
  const readings = useRef(remote?.memory.readings ?? new Map<string, FilePreviewReading>());
  const panelRef = useRef<HTMLElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const tabPanelId = useId();
  const tabList = useRef<HTMLDivElement>(null);
  const focusTab = useRef(false);
  const { openFile } = useContext(FileOpeningContext);
  const zh = language === 'zh';
  const t: Translate = (cn, en) => zh ? cn : en;
  const label = (cn: string, en: string) => ({ 'aria-label': t(cn, en), 'data-tooltip': t(cn, en) });
  const activeIndex = tabs.findIndex(tab => tab.key === active);
  const hasStrip = tabs.length > 1;
  let reading = active ? readings.current.get(active) : undefined;
  if (active && !reading) { reading = newPreviewReading(); readings.current.set(active, reading); }
  const media = file?.mode === 'audio' || file?.mode === 'video';
  const canZoom = open && !media && Boolean(file && file.mode !== 'pdf' && (file.mode !== 'image' || svgSource && file.text !== undefined));
  const wheelZoom = open && window.desktop?.platform === 'win32'
    && (file?.mode === 'text' || file?.mode === 'markdown' || file?.mode === 'docx' && Boolean(file.document));
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try { await operation(); } catch (error) { onError(String(error instanceof Error ? error.message : error)); }
    finally { setBusy(false); }
  };
  const zoomBy = useCallback((action: 'in' | 'out' | 'reset') => setZoom(value => stepPreviewZoom(value, action)), []);
  const handleZoom = (event: KeyboardEvent<HTMLElement>) => {
    if (!canZoom || !event.currentTarget.contains(event.target as Node)) return;
    const action = previewZoomAction(event.nativeEvent, window.desktop?.platform === 'darwin');
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    zoomBy(action);
  };
  const browse = () => remote ? remote.browse() : void run(() => openFile());
  const openLabel = remote ? t('打开远端文件', 'Open remote file') : t('打开文件', 'Open file');
  const fileDrag = (event: DragEvent) => !remote && event.nativeEvent.isTrusted && event.dataTransfer.types.includes('Files');
  useEffect(() => {
    if (!open) setDragging(false);
  }, [open]);
  useEffect(() => {
    if (!dragging) return;
    const clear = () => setDragging(false);
    window.addEventListener('blur', clear);
    window.addEventListener('dragend', clear);
    return () => { window.removeEventListener('blur', clear); window.removeEventListener('dragend', clear); };
  }, [dragging]);
  useLayoutEffect(() => {
    for (const key of readings.current.keys()) if (!tabs.some(tab => tab.key === key)) readings.current.delete(key);
    const selected = tabList.current?.querySelector<HTMLButtonElement>('[aria-selected=true]');
    if (focusTab.current) {
      focusTab.current = false;
      (selected ?? (tabs.length ? panelRef.current?.querySelector<HTMLElement>('.file-preview-tabpanel') : chooser.current))?.focus();
    }
    if (selected && tabList.current) {
      const tab = selected.parentElement!.getBoundingClientRect();
      const list = tabList.current.getBoundingClientRect();
      if (tab.left < list.left + 4) tabList.current.scrollLeft += tab.left - list.left - 4;
      if (tab.right > list.right - 4) tabList.current.scrollLeft += tab.right - list.right + 4;
    }
  }, [active, tabs]);
  const closeTab = (tab: FilePreviewTab) => {
    readings.current.delete(tab.key);
    focusTab.current = true;
    onCloseTab(tab.key);
  };
  const keyboardTab = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
    if (next === undefined && event.key !== 'Delete') return;
    event.preventDefault();
    if (next === undefined) closeTab(tabs[index]);
    else {
      tabList.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
      void onSelectTab(tabs[next]);
    }
  };
  const displayName = (tab: FilePreviewTab) => tab.path ? tab.name : pastedTextName(language);
  const closeSingle = !hasStrip && active && <button type="button" className="icon-button file-preview-close-single" {...label('关闭文件标签', 'Close file tab')}
    onClick={() => closeTab(tabs[0])}><X size={14}/></button>;
  const issueText = (reason: FilePreviewDropIssue['reason']) => ({
    native: t('不是本地文件', 'Not a local file'), 'too-many': t('文件标签已满', 'File tab limit reached'),
    regular: t('仅支持普通文件，不支持文件夹', 'Only regular files, not folders'),
    unsupported: t('此格式不支持在此处预览', 'This format cannot be previewed here'),
    sensitive: t('敏感文件不支持预览', 'Sensitive files cannot be previewed'),
    unreadable: t('无法读取为预览', 'Could not read the preview'), context: t('预览已切换，请重试', 'Preview changed. Try again.'),
  }[reason]);
  const { privateOwner } = useContext(FileOpeningContext);
  return <aside id={remote ? 'ssh-file-panel' : 'file-panel'} data-private-owner={privateOwner} ref={panelRef} className={`file-preview-panel right-inspector-surface${expanded ? ' is-expanded' : ''}${open ? '' : ' is-closing'}`}
    style={{ visibility: present && !replaced ? undefined : 'hidden' }} aria-label={t('文件预览', 'File preview')}
    aria-hidden={!open} inert={!open} data-preview-text-zoom={canZoom || undefined} onKeyDownCapture={handleZoom}
    onDragEnter={event => { if (fileDrag(event)) { event.preventDefault(); setDragging(true); } }}
    onDragOver={event => { if (fileDrag(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragging(true); } }}
    onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); setDragging(false); }}>
    <header className="right-panel-header"><h2>{t('文件预览', 'File preview')}</h2>
      <button className="icon-button" aria-label={openLabel} data-tooltip={openLabel} disabled={busy} onClick={browse}><FolderOpen size={16}/></button>
      <RightPanelWidthControl panel="file" language={language} value={expanded ? 'fullscreen' : width} onChange={chooseWidth} onError={onError}/>
      <RightPanelExpandButton expanded={expanded} language={language} onToggle={onToggleExpanded}/>
      <button className="icon-button" {...label('关闭文件预览', 'Close file preview')} onClick={onClose}><X size={16}/></button>
    </header>
    {remote?.picker}
    {!remote?.picker && hasStrip && <div ref={tabList} className="file-preview-tabs" role="tablist" aria-label={t('已打开的文件', 'Open files')}>
      {tabs.map((tab, index) => {
        const name = displayName(tab);
        const hint = previewTabPathHint(tab, tabs);
        const closeLabel = t(`关闭 ${tab.path ?? name}`, `Close ${tab.path ?? name}`);
        return <div key={tab.key} className="file-preview-tab text-tabs" role="presentation">
          <button id={`${tabPanelId}-${index}`} type="button" className="text-tab" role="tab" aria-selected={tab.key === active}
            aria-controls={tabPanelId} tabIndex={tab.key === active ? 0 : -1} title={tab.path ?? name} aria-label={hint ? tab.path : name}
            onClick={() => void onSelectTab(tab)} onKeyDown={event => keyboardTab(event, index)}>
            <span>{name}</span>{hint && <small dir="ltr">{hint}</small>}
          </button>
          <button type="button" className="icon-button" aria-label={closeLabel} data-tooltip={closeLabel}
            tabIndex={tab.key === active ? 0 : -1} onClick={() => closeTab(tab)}><X size={13}/></button>
        </div>;
      })}
    </div>}
    {dropIssues?.length ? <div className="file-preview-drop-notice">
      <div role="status">{t('部分文件未打开：', 'Files not opened: ')}
        {dropIssues.slice(0, 3).map(({ name, reason }, index) => <div key={index}>{name && `${name}: `}{issueText(reason)}</div>)}
        {dropIssues.length > 3 && <div>{t(`另有 ${dropIssues.length - 3} 项`, `${dropIssues.length - 3} more`)}</div>}
      </div>
      <button type="button" className="icon-button" {...label('关闭提示', 'Dismiss notice')} onClick={clearDropIssues}><X size={14}/></button>
    </div> : null}
    {remote?.picker ? null : tabs.length > 0 ? <div id={tabPanelId} className="file-preview-tabpanel" role={hasStrip ? 'tabpanel' : undefined}
      aria-labelledby={hasStrip && activeIndex >= 0 ? `${tabPanelId}-${activeIndex}` : undefined} tabIndex={-1}>
      {file && reading && present && !replaced && (!media || open) ? <FilePreviewBody key={active} file={file} reading={reading} language={language} t={t}
        zoom={zoom} wheelZoom={wheelZoom} setSvgSource={setSvgSource} zoomBy={zoomBy} busy={busy} run={run} onError={onError} closeSingle={closeSingle} remote={remote}/>
        : loading || loadError ? <><div className="file-preview-identity"><div><strong>{activeIndex >= 0 && displayName(tabs[activeIndex])}</strong></div>{closeSingle}</div><div className="file-preview-document-state" role="status">
          {loading ? t('正在读取文件…', 'Loading file\u2026') : loadError}
          {loadError && <button onClick={() => void onSelectTab(tabs[activeIndex])}>{t('重试', 'Retry')}</button>}
        </div></> : null}
    </div> : <div className="file-preview-empty"><FileText size={32} strokeWidth={1.2}/>
      <button ref={chooser} disabled={busy} onClick={browse}><FolderOpen size={16}/>{openLabel}</button></div>}
    {open && dragging && <div className="file-preview-drop-target" role="status"><span><FileText size={16}/>{t('松开以预览文件', 'Drop to preview files')}</span></div>}
  </aside>;
}

function FilePreviewBody({ file, reading, language, t, zoom, wheelZoom, setSvgSource, zoomBy, busy, run, onError, closeSingle, remote }: {
  file: FilePreviewData; reading: FilePreviewReading; language: 'zh' | 'en'; t: Translate; zoom: number; wheelZoom: boolean;
  setSvgSource: (value: boolean) => void; zoomBy: (action: 'in' | 'out' | 'reset') => void;
  busy: boolean; run: (operation: () => Promise<unknown>) => Promise<void>; onError: (error: string) => void; closeSingle: ReactNode;
  remote?: PanelProps['remote'];
}) {
  const [source, setSource] = useState(reading.source);
  const [actualSize, setActualSize] = useState(reading.actualSize);
  const [wrap, setWrap] = useState(reading.wrap);
  const { openFile, privateOwner } = useContext(FileOpeningContext);
  const scroll = useRef<HTMLDivElement>(null);
  const showSource = file?.mode === 'text' || (source && file?.text !== undefined);
  const sourceText = file?.text;
  const sourceLanguage = file?.pastedText ? undefined : file?.language;
  const highlighted = useMemo(() => showSource && sourceText !== undefined && sourceLanguage && hljs.getLanguage(sourceLanguage)
    ? hljs.highlight(sourceText, { language: sourceLanguage }).value : undefined, [showSource, sourceText, sourceLanguage]);
  const lineCount = useMemo(() => sourceText?.split('\n').length, [sourceText]);
  const showImage = file?.mode === 'image' && !showSource;
  const showTable = file?.mode === 'table' && !showSource;
  const scrollKey = showSource ? 'source' : showImage ? `image:${actualSize}` : 'content';
  useLayoutEffect(() => {
    const element = scroll.current;
    const prior = reading.offsets[scrollKey];
    if (element && prior) element.scrollTo(prior.left, prior.top);
  }, [reading, scrollKey]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!wheelZoom || !element) return;
    const handleWheel = createPreviewWheelZoom(zoomBy);
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [scrollKey, wheelZoom, zoomBy]);
  useLayoutEffect(() => { setSvgSource(file.mode === 'image' && showSource); }, [file.mode, showSource, setSvgSource]);
  const label = (cn: string, en: string) => ({ 'aria-label': t(cn, en), 'data-tooltip': t(cn, en) });
  const changeSource = (value: boolean) => { reading.source = value; setSource(value); };
  const refresh = file && !file.pastedText && <button className="icon-button" {...label('刷新文件', 'Refresh file')} disabled={busy}
    onClick={() => void run(() => remote ? remote.refresh(file) : openFile({ grantId: file.id }, 'preview', false))}><RefreshCw size={15}/></button>;
  const ModeIcon = file.mode === 'audio' ? Music : file.mode === 'video' ? Film
    : file.mode === 'image' ? ImageIcon : file.mode === 'table' ? Table2 : FileText;
  return <>
        <div className="file-preview-identity"><ModeIcon size={17}/><div><strong title={file.pastedText ? undefined : file.name}>
          {file.pastedText ? pastedTextName(language) : file.name}</strong>{!file.pastedText && <span title={file.path}>{file.path}</span>}</div>
          {!file.pastedText && !remote && !privateOwner && <FileOpenButton target={{ grantId: file.id }} language={language} onError={onError}/>}
          {closeSingle}</div>
        {file.mode === 'audio' || file.mode === 'video' ? <PreviewMedia key={file.revision} file={file} t={t} refresh={refresh}/>
        : file.mode === 'pdf' ? <Suspense fallback={<div className="file-preview-document-state" role="status">{t('正在读取 PDF…', 'Loading PDF\u2026')}</div>}>
          <FilePreviewPdf bytes={file.bytes} language={language} refresh={refresh} reading={reading.pdf}/>
        </Suspense> : <>
        <div className="file-preview-toolbar">
          {(file.mode === 'markdown' || file.mode === 'table' || (file.mode === 'image' && sourceText !== undefined)) && <div className="file-preview-modes" role="group" aria-label={t('显示方式', 'View mode')}>
            <button className="icon-button" {...(file.mode === 'image' ? label('图像预览', 'Image preview')
              : file.mode === 'table' ? label('表格预览', 'Table preview') : label('排版预览', 'Rendered preview'))} aria-pressed={!showSource} onClick={() => changeSource(false)}>
              <ModeIcon size={15}/>
            </button>
            <button className="icon-button" {...label('查看源码', 'View source')} aria-pressed={showSource} onClick={() => changeSource(true)}><Code2 size={15}/></button>
          </div>}
          {showSource && <button className="icon-button" {...label('自动换行', 'Wrap lines')} aria-pressed={wrap}
            onClick={() => { reading.wrap = !wrap; setWrap(!wrap); }}><WrapText size={15}/></button>}
          {showImage && <button className="icon-button" {...label('原始尺寸', 'Actual size')} aria-pressed={actualSize}
            onClick={() => { reading.actualSize = !actualSize; setActualSize(!actualSize); }}><Scan size={15}/></button>}
          <span className="file-preview-type">{file.mode === 'table' || showImage ? file.format : file.mode === 'docx'
            ? t('DOCX 内容预览 · 不保留原始分页', 'DOCX content preview · Original pagination not retained') : file.language ?? 'text'}</span>
          <div className="file-preview-actions">
            {!showImage && <div className="file-preview-zoom" role="group" aria-label={t('预览文字缩放', 'Preview text zoom')}>
              <button className="icon-button" {...label('缩小文字', 'Decrease text size')}
                disabled={zoom === FILE_PREVIEW_ZOOM_LEVELS[0]} onClick={() => zoomBy('out')}><Minus size={15}/></button>
              <button className="icon-button file-preview-zoom-reset" aria-label={t(`${zoom}%，重置为 100%`, `${zoom}%, reset to 100%`)}
                data-tooltip={t('重置文字缩放', 'Reset text zoom')} onClick={() => zoomBy('reset')}>{zoom}%</button>
              <button className="icon-button" {...label('放大文字', 'Increase text size')}
                disabled={zoom === FILE_PREVIEW_ZOOM_LEVELS.at(-1)} onClick={() => zoomBy('in')}><Plus size={15}/></button>
            </div>}
            {sourceText !== undefined && (file.mode !== 'image' || showSource) && <button className="icon-button" {...label('复制文件内容', 'Copy file content')} disabled={busy} onClick={() => void run(() => window.desktop!.copyText(sourceText))}><Copy size={15}/></button>}
            {refresh}
          </div>
        </div>
        <div className={`file-preview-scroll${showImage ? ' is-image' : ''}${showTable ? ' is-table' : ''}`} key={scrollKey}
          ref={scroll} style={{ '--file-preview-text-scale': zoom / 100 } as CSSProperties} tabIndex={showTable ? undefined : 0}
          onScroll={event => { const { scrollLeft: left, scrollTop: top } = event.currentTarget; reading.offsets[scrollKey] = { left, top }; }}>
          {file.mode === 'image' && showImage
            ? <PreviewImage src={file.image} name={file.name} actualSize={actualSize} error={t('无法显示此图像', 'Could not display this image')}/>
            : file.mode === 'table' && showTable
            ? <FilePreviewTable text={file.text} format={file.format} language={language} reading={reading.table}/>
            : file.mode === 'docx'
            ? <DocxPreview file={file} t={t}/>
            : file.mode === 'markdown' && !showSource
            ? <div className="file-preview-markdown message-body"><Markdown skipHtml remarkPlugins={messageRemarkPlugins} rehypePlugins={messageRehypePlugins}
              components={{
                a: ({ href, children }) => !privateOwner && /^https?:\/\//i.test(href ?? '') ? <MessageLink href={href} language={language}>{children}</MessageLink> : <span>{children}</span>,
                img: ({ alt }) => <span>{alt}</span>,
              }}>{file.text}</Markdown></div>
            : <pre className={`file-preview-source${wrap ? ' is-wrapped' : ''}`}><code
                {...(highlighted ? { dangerouslySetInnerHTML: { __html: highlighted } } : { children: sourceText })}/></pre>}
        </div>
        </>}
        <footer className="file-preview-footer"><span>{file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${(file.size / 1024).toFixed(1)} KB`}{lineCount !== undefined && !showImage && !showTable ? ` · ${lineCount} ${t('行', 'lines')}` : ''}</span><span>{t('只读', 'Read only')}</span></footer>
  </>;
}

function PreviewMedia({ file, t, refresh }: { file: Extract<FilePreviewData, { mode: 'audio' | 'video' }>; t: Translate; refresh: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [menu, setMenu] = useState(false);
  const speedButton = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  const Player = file.mode;
  const ref = useRef<HTMLMediaElement>(null);
  const label = (text: string) => ({ 'aria-label': text, 'data-tooltip': text });
  const seek = (seconds: number) => {
    const player = ref.current;
    if (player && Number.isFinite(player.duration))
      player.currentTime = Math.min(player.duration, Math.max(0, player.currentTime + seconds));
  };
  const back = <button className="icon-button media-skip" {...label(t('后退 10 秒', 'Back 10 seconds'))} onClick={() => seek(-10)}><RotateCcw size={20}/><span>10</span></button>;
  const forward = <button className="icon-button media-skip" {...label(t('前进 10 秒', 'Forward 10 seconds'))} onClick={() => seek(10)}><RotateCw size={20}/><span>10</span></button>;
  useLayoutEffect(() => {
    const player = ref.current;
    if (!player) return;
    player.src = `dfsc-media://preview/${file.id}`;
    return () => {
      player.pause();
      player.removeAttribute('src');
      player.load();
    };
  }, [file.id, failed]);
  return <>
    <div className="file-preview-toolbar media-tools">
      <span className="file-preview-type">{file.format}</span>
      {!failed && Player === 'video' && <>{back}{forward}</>}
      <div className="file-preview-actions">
        {!failed && <>
          <button className="icon-button media-rate" ref={speedButton} aria-haspopup="menu" aria-expanded={menu}
            {...label(t(`播放速度 ${speed} 倍`, `Playback speed ${speed}x`))} onClick={() => setMenu(!menu)}>{speed}&times;</button>
          <AppMenu anchor={speedButton} open={menu} label={t('播放速度', 'Playback speed')} selected={String(speed)}
            items={[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(value => ({ id: String(value), label: `${value}\u00d7` }))}
            onSelect={value => { if (ref.current) ref.current.playbackRate = Number(value); }} onClose={closeMenu}/>
          <button className="icon-button" aria-pressed={loop} {...label(t('单曲循环', 'Loop playback'))}
            onClick={() => setLoop(!loop)}><Repeat1 size={16}/></button>
        </>}
        {refresh}
      </div>
    </div>
    <div className={`file-preview-media is-${Player}`} data-playing={playing || undefined}>
      {failed ? <span role="status">{t('无法播放，文件可能已损坏或编码不受支持。', 'Cannot play this file. It may be damaged or use an unsupported codec.')}</span>
        : <>
          {Player === 'audio' && <div className="media-deck">{back}<div className="media-record">
            <button className="media-vinyl" aria-label={playing ? t('暂停', 'Pause') : t('播放', 'Play')} onClick={() => {
              const player = ref.current;
              if (player?.paused) void player.play().catch(() => { if (player.error) setFailed(true); });
              else player?.pause();
            }}><span>{file.cover && !coverFailed && <img src={file.cover} alt="" onError={() => setCoverFailed(true)}/>}</span></button>
            <i aria-hidden/>
          </div>{forward}</div>}
          {Player === 'audio' && <strong title={file.name}>{file.name.replace(/\.[^.]+$/, '')}</strong>}
          <Player ref={node => { ref.current = node; }} aria-label={file.name} controls loop={loop} preload="metadata" playsInline
            onPlaying={() => setPlaying(true)} onWaiting={() => setPlaying(false)} onPause={() => setPlaying(false)}
            onRateChange={event => setSpeed(event.currentTarget.playbackRate)}
            controlsList="nodownload noremoteplayback" disablePictureInPicture onError={() => setFailed(true)}/>
        </>}
    </div>
  </>;
}

function PreviewImage({ src, name, actualSize, error }: { src: string; name: string; actualSize: boolean; error: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  return <div className={`file-preview-image${actualSize && !failed ? ' is-actual' : ''}`}>
    {failed ? <div className="file-preview-image-error" role="status"><ImageOff size={23}/>{error}</div>
      : <img src={src} alt={name} draggable={false} onError={() => setFailed(true)}/>}
  </div>;
}
