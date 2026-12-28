import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ClipboardPaste, Copy, Eraser, PanelBottom, PanelRight, Plus, X } from 'lucide-react';
import { normalizedWorkspaceKey } from './workspace-key';
import type { DesktopBridge, TerminalInfo, TerminalSnapshot } from './contracts';
import type { NativeRef } from './worker-management';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { RightPanelWidthControl } from './RightPanelWidthControl';
import { TerminalHeightHandle } from './TerminalHeightHandle';
import { terminalHeightBounds, type TerminalDock } from './panel-preferences';
import '@xterm/xterm/css/xterm.css';
import './terminal-panel.css';

type Chunk = { seq: number; data: string };
type Controller = { terminal: Terminal; fit: FitAddon; element: HTMLDivElement; seq: number; info: TerminalInfo; hydrated: boolean; pending: Chunk[] };
const directoryKey = (value: string) => normalizedWorkspaceKey(value, window.desktop?.platform ?? 'win32');
type RemoteTerminalEvent = import('./contracts').TerminalEvent | { type: 'snapshot'; terminal: TerminalSnapshot };
export type RemoteTerminalTransport = Pick<DesktopBridge, 'terminalList' | 'terminalCreate' | 'terminalWrite' |
  'terminalResize' | 'terminalClose'> & Partial<Pick<DesktopBridge, 'terminalAck'>> & {
    onTerminalEvent(callback: (event: RemoteTerminalEvent) => void): () => void;
  };

type TerminalBridge = Pick<DesktopBridge, 'terminalList' | 'terminalCreate' | 'terminalWrite' | 'terminalResize'
  | 'terminalAck' | 'terminalClose' | 'onTerminalEvent'>;

function localTerminal(desktop: DesktopBridge, ref: NativeRef): TerminalBridge {
  const snapshots = async (type: 'terminal_list' | 'terminal_create') => {
    const reply = await desktop.workerNative({ ...ref, type });
    if (reply.type !== 'terminals') throw new Error('worker:stale');
    return reply.value;
  };
  return {
    terminalList: () => snapshots('terminal_list'),
    terminalCreate: async () => (await snapshots('terminal_create'))[0],
    terminalWrite: async (id, data) => { await desktop.workerNative({ ...ref, type: 'terminal_write', id, data }); },
    terminalResize: async (id, cols, rows) => { await desktop.workerNative({ ...ref, type: 'terminal_resize', id, cols, rows }); },
    terminalAck: async (id, seq) => { await desktop.workerNative({ ...ref, type: 'terminal_ack', id, seq }); },
    terminalClose: async id => { await desktop.workerNative({ ...ref, type: 'terminal_close', id }); },
    onTerminalEvent: callback => desktop.onWorkerTerminal!(ref.generation, callback),
  };
}

export function TerminalPanel({ native, open, replaced, overlay, expanded, runtimeId, cwd, language, onClose, onToggleExpanded, onError, width, onWidthChange,
  dock = 'right', onDockChange, height = 280, onHeightChange, bottomHost, rightHost, onResizeActive, remote }: {
  open: boolean; replaced: boolean; overlay: boolean; expanded: boolean; runtimeId?: string; cwd?: string;
  native?: NativeRef;
  language: 'zh' | 'en'; onClose: () => void; onToggleExpanded: () => void; onError: (error: string) => void;
  width: 'standard' | 'wide'; onWidthChange: (value: 'standard' | 'wide') => void;
  dock?: TerminalDock; onDockChange?: (dock: TerminalDock) => void;
  height?: number; onHeightChange?: (height: number) => void;
  bottomHost?: RefObject<HTMLDivElement | null>; rightHost?: RefObject<HTMLDivElement | null>;
  onResizeActive?: (active: boolean) => void;
  remote?: { transport: RemoteTerminalTransport; label: string };
}) {
  const [transport] = useState(() => remote ? remote.transport : native && window.desktop ? localTerminal(window.desktop, native) : window.desktop);
  const prefix = remote ? 'ssh-terminal' : native ? 'worker-terminal' : 'terminal';
  const [mount] = useState(() => {
    const element = document.createElement('div');
    element.className = 'terminal-mount';
    return element;
  });
  const bottom = dock === 'bottom' && !expanded;
  // A stable portal host moves between docks; neither React nor xterm is remounted.
  useLayoutEffect(() => {
    const target = bottom ? bottomHost?.current : rightHost?.current;
    if (!target) return;
    const focused = mount.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    target.append(mount);
    focused?.focus({ preventScroll: true });
  }, [bottom, bottomHost, rightHost, mount]);
  useLayoutEffect(() => () => mount.remove(), [mount]);
  const [localHeight, setLocalHeight] = useState(height);
  const [heightBounds, setHeightBounds] = useState({ min: 140, max: 600 });
  const [resizing, setResizing] = useState(false);
  useEffect(() => setLocalHeight(height), [height]);
  useLayoutEffect(() => {
    const parent = bottomHost?.current?.parentElement;
    if (!parent || !bottom) return;
    const composer = parent.querySelector<HTMLElement>('.composer-wrap');
    const measure = () => setHeightBounds(terminalHeightBounds(parent.clientHeight, composer?.offsetHeight ?? 150));
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    if (composer) observer.observe(composer);
    measure();
    return () => observer.disconnect();
  }, [bottom, bottomHost]);
  const displayHeight = Math.max(heightBounds.min, Math.min(heightBounds.max, localHeight));
  const dragState = useCallback((active: boolean) => { setResizing(active); onResizeActive?.(active); }, [onResizeActive]);
  const controllers = useRef(new Map<string, Controller>());
  const loaded = useRef(new Set<string>());
  const loading = useRef(new Set<string>());
  const creating = useRef(new Set<string>());
  const closed = useRef(new Set<string>());
  const orphanChunks = useRef(new Map<string, Chunk[]>());
  const host = useRef<HTMLDivElement>(null);
  const [infos, setInfos] = useState<TerminalInfo[]>([]);
  const [active, setActive] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [present, setPresent] = useState(open);
  const latest = useRef({ language, onError });
  latest.current = { language, onError };
  const scope = remote ? cwd ?? '' : directoryKey(cwd ?? '');
  const tabs = infos.filter(info => (remote ? info.cwd : directoryKey(info.cwd)) === scope);
  const selected = tabs.find(info => info.id === active[scope]) ?? tabs[0];
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const shell = remote?.label ?? (window.desktop?.platform === 'darwin' ? 'zsh' : 'PowerShell');
  if (open && !present) setPresent(true);
  const report = () => latest.current.onError(latest.current.language === 'zh' ? '终端操作失败，请重试' : 'Terminal operation failed. Please retry.');
  const sync = () => setInfos([...controllers.current.values()].map(controller => controller.info));
  const theme = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    const style = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    return { background: document.documentElement.dataset.customBackgroundSurfaces === 'true' ? '#00000000' : color('--bg', '#ffffff'),
      foreground: color('--ink', '#202124'),
      cursor: color('--ink', '#202124'), selectionBackground: '#7186aa55',
      black: dark ? '#8d949e' : '#30343a', red: dark ? '#e97883' : '#b73f50', green: dark ? '#70bf95' : '#287751',
      yellow: dark ? '#d7b259' : '#8d661c', blue: dark ? '#88aceb' : '#3b64a8', magenta: dark ? '#c69ce0' : '#8752a5',
      cyan: dark ? '#69bfd0' : '#26788a', white: dark ? '#e4e7eb' : '#38424c',
      brightBlack: dark ? '#a5aab3' : '#65707a', brightRed: dark ? '#ee6f79' : '#bc3949',
      brightGreen: dark ? '#68bd94' : '#287751', brightYellow: dark ? '#dfba61' : '#96651b',
      brightBlue: dark ? '#99b9ee' : '#3b64a8', brightMagenta: dark ? '#cfa6e4' : '#8752a5',
      brightCyan: dark ? '#77c8d8' : '#26788a', brightWhite: dark ? '#fafbfc' : '#282e36' };
  };
  const copy = async (controller?: Controller) => {
    const text = controller?.terminal.getSelection();
    if (text) try { await window.desktop?.copyText(text); } catch { report(); }
  };
  const paste = async (controller?: Controller) => {
    if (!controller || controller.info.status !== 'running') return;
    try {
      const text = await window.desktop?.terminalPasteText();
      if (text !== undefined && controllers.current.get(controller.info.id) === controller) {
        controller.terminal.paste(text);
        controller.terminal.focus();
      }
    } catch { report(); }
  };
  const ensure = (info: TerminalInfo) => {
    let controller = controllers.current.get(info.id);
    if (controller) {
      controller.info = info;
      controller.terminal.options.cursorBlink = info.status === 'running';
      return controller;
    }
    const terminal = new Terminal({ fontFamily: '"Cascadia Code", Consolas, monospace', fontSize: 13,
      lineHeight: 1.25, scrollback: 5000, screenReaderMode: true, theme: theme(), cursorBlink: info.status === 'running',
      cols: info.cols, rows: info.rows, allowTransparency: true });
    terminal.options.linkHandler = { activate: () => {} };
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    const element = document.createElement('div');
    element.className = 'terminal-view';
    element.dataset.terminalId = info.id;
    element.hidden = true;
    host.current?.append(element);
    terminal.open(element);
    terminal.textarea?.setAttribute('aria-label', shell);
    terminal.parser.registerOscHandler(52, () => true);
    controller = { terminal, fit, element, seq: 0, info, hydrated: false, pending: orphanChunks.current.get(info.id) ?? [] };
    orphanChunks.current.delete(info.id);
    controllers.current.set(info.id, controller);
    terminal.onData(data => {
      if (controllers.current.get(info.id)?.info.status === 'running')
        void transport?.terminalWrite(info.id, data).catch(report);
    });
    terminal.onResize(({ cols, rows }) => {
      if (controllers.current.has(info.id)) void transport?.terminalResize(info.id, cols, rows).catch(report);
    });
    terminal.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true;
      if ((window.desktop?.platform === 'darwin' ? event.metaKey : event.ctrlKey) && !event.altKey && (event.key.toLowerCase() === 'c') &&
        (event.shiftKey || terminal.hasSelection())) {
        event.preventDefault(); void copy(controllers.current.get(info.id)); return false;
      }
      if ((window.desktop?.platform === 'darwin' ? event.metaKey : event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'v') {
        event.preventDefault(); void paste(controllers.current.get(info.id)); return false;
      }
      return true;
    });
    return controller;
  };
  const write = (controller: Controller, seq: number, data: string) => {
    if (seq <= controller.seq) return;
    controller.seq = seq;
    controller.terminal.write(data, () => {
      if (controllers.current.get(controller.info.id) === controller)
        void transport?.terminalAck?.(controller.info.id, seq).catch(() => {});
    });
  };
  const replay = (snapshot: TerminalSnapshot) => {
    if ((remote && !host.current) || closed.current.has(snapshot.id)) return;
    const controller = ensure(snapshot);
    const chunks = [...snapshot.chunks, ...controller.pending].sort((a, b) => a.seq - b.seq);
    controller.hydrated = true;
    controller.pending = [];
    chunks.forEach(chunk => write(controller, chunk.seq, chunk.data));
    sync();
  };
  useEffect(() => {
    const bridge = transport;
    if (!bridge) return;
    const unsubscribe = bridge.onTerminalEvent((event: RemoteTerminalEvent) => {
      if (event.type === 'snapshot') replay(event.terminal);
      else if (event.type === 'state') {
        if (!closed.current.has(event.terminal.id)) { ensure(event.terminal); sync(); }
      }
      else if (event.type === 'data') {
        if (closed.current.has(event.id)) return;
        const controller = controllers.current.get(event.id);
        if (controller?.hydrated) write(controller, event.seq, event.data);
        else if (controller) controller.pending.push(event);
        else {
          const chunks = orphanChunks.current.get(event.id) ?? [];
          chunks.push(event); orphanChunks.current.set(event.id, chunks);
        }
      } else {
        closed.current.add(event.id); orphanChunks.current.delete(event.id);
        const controller = controllers.current.get(event.id);
        controller?.terminal.dispose(); controller?.element.remove();
        controllers.current.delete(event.id); sync();
      }
    });
    let live = true;
    if (!remote) void bridge.terminalList().then(snapshots => {
      if (!live) return;
      snapshots.forEach(replay);
    }).catch(() => {}); // Opening a directory retries a failed background restore.
    const syncTheme = () => {
      controllers.current.forEach(controller => { controller.terminal.options.theme = theme(); });
    };
    const finishTheme = (event: TransitionEvent) => {
      if (event.target === document.documentElement && ['--bg', '--ink'].includes(event.propertyName)) syncTheme();
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style', 'data-custom-background-surfaces'] });
    document.documentElement.addEventListener('transitionend', finishTheme);
    document.documentElement.addEventListener('transitioncancel', finishTheme);
    return () => {
      live = false;
      unsubscribe(); observer.disconnect();
      document.documentElement.removeEventListener('transitionend', finishTheme);
      document.documentElement.removeEventListener('transitioncancel', finishTheme);
      controllers.current.forEach(controller => { controller.terminal.dispose(); controller.element.remove(); });
      controllers.current.clear();
    };
  }, [transport]);
  const create = async (id: string, directory: string) => {
    if (!transport || creating.current.has(directory)) return;
    creating.current.add(directory); setPending(true);
    try {
      const snapshot = await transport.terminalCreate(id);
      replay(snapshot);
      setActive(value => ({ ...value, [directory]: snapshot.id }));
    } catch { report(); }
    finally { creating.current.delete(directory); setPending(creating.current.size > 0); }
  };
  useEffect(() => {
    if (!open || !runtimeId || !cwd || !transport || loaded.current.has(scope) || loading.current.has(scope)) return;
    const bridge = transport;
    const id = runtimeId;
    const directory = scope;
    loading.current.add(directory);
    void bridge.terminalList(id).then(async snapshots => {
      snapshots.forEach(replay);
      loaded.current.add(directory);
      if (!snapshots.length && !remote) await create(id, directory);
    }).catch(report).finally(() => loading.current.delete(directory));
  }, [open, runtimeId, scope, transport]);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    controllers.current.forEach(controller => { controller.element.hidden = controller.info.id !== selected?.id; });
    const controller = selected && controllers.current.get(selected.id);
    if (!open || !controller) return;
    const fit = () => {
      if (controllers.current.get(controller.info.id) !== controller || element.clientWidth < 30 || element.clientHeight < 30) return;
      const size = controller.fit.proposeDimensions();
      if (size) controller.terminal.resize(Math.min(500, Math.max(2, size.cols)), Math.min(300, Math.max(1, size.rows)));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, [open, selected?.id, infos.length, expanded, dock]);
  useEffect(() => {
    if (open && selected) controllers.current.get(selected.id)?.terminal.focus();
  }, [open, selected?.id]);
  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  const controller = selected && controllers.current.get(selected.id);
  const content = <div className={`terminal-track${bottom ? ' is-bottom' : ''}${open ? ' is-open' : ''}${width === 'wide' ? ' is-wide' : ''}${overlay && !bottom ? ' is-overlay' : ''}${replaced ? ' is-replaced' : ''}${resizing ? ' is-resizing' : ''}`}
    style={bottom ? { height: open && !replaced ? displayHeight : 0 } : undefined}>
    {bottom && <TerminalHeightHandle height={displayHeight} {...heightBounds} language={language} onPreview={setLocalHeight}
      onCommit={value => onHeightChange?.(Math.max(140, value))} onDragging={dragState}/>}
    <aside id={`${prefix}-panel`} className={`terminal-panel${bottom ? ' is-bottom' : ' right-inspector-surface'}${expanded ? ' is-expanded' : ''}${open ? '' : ' is-closing'}`}
      style={{ visibility: present && !replaced ? undefined : 'hidden' }} aria-label={t('终端', 'Terminal')} aria-hidden={!open} inert={!open}>
      <header className="right-panel-header"><h2>{t('终端', 'Terminal')}</h2>
        {onDockChange && <button type="button" className="icon-button" data-terminal-dock={dock}
          aria-label={dock === 'right' ? t('停靠到底部', 'Dock terminal to bottom') : t('停靠到右侧', 'Dock terminal to right')}
          data-tooltip={dock === 'right' ? t('停靠到底部', 'Dock terminal to bottom') : t('停靠到右侧', 'Dock terminal to right')}
          onClick={() => onDockChange(dock === 'right' ? 'bottom' : 'right')}>
          {dock === 'right' ? <PanelRight size={15}/> : <PanelBottom size={15}/>}
        </button>}
        {!bottom && <RightPanelWidthControl panel="terminal" language={language} value={expanded ? 'fullscreen' : width}
          onChange={value => {
            if (value === 'standard' || value === 'wide') onWidthChange(value);
            if ((value === 'fullscreen') !== expanded) onToggleExpanded();
          }} onError={onError}/>}
        <RightPanelExpandButton expanded={expanded} language={language} onToggle={onToggleExpanded}/>
        <button className="icon-button" aria-label={t('关闭终端面板', 'Close terminal panel')} onClick={onClose}><X size={16}/></button>
      </header>
      <div className="terminal-tabs" role="tablist" aria-label={t('终端标签', 'Terminal tabs')}>
        {tabs.map(info => <div className={`terminal-tab${selected?.id === info.id ? ' is-active' : ''}`} key={info.id}>
          <button className="text-tab" role="tab" aria-selected={selected?.id === info.id} aria-controls={`${prefix}-output`}
            onClick={() => setActive(value => ({ ...value, [scope]: info.id }))}>{info.title}</button>
          <button className="icon-button" aria-label={`${t('结束', 'End')} ${info.title}`} data-tooltip={t('结束终端', 'End terminal')}
            onClick={() => void transport?.terminalClose(info.id).catch(report)}><X size={12}/></button>
        </div>)}
        <button className="icon-button" disabled={!runtimeId || pending || loading.current.has(scope) || tabs.length >= 8}
          aria-label={t('新建终端', 'New terminal')} data-tooltip={t('新建终端', 'New terminal')}
          onClick={() => runtimeId && void create(runtimeId, scope)}><Plus size={16}/></button>
      </div>
      <div className="terminal-toolbar">
        <span>{shell}</span>
        <button className="icon-button" disabled={!selected} aria-label={t('复制所选文本', 'Copy selected text')}
          data-tooltip={t('复制所选文本', 'Copy selected text')} onClick={() => void copy(controller)}><Copy size={14}/></button>
        <button className="icon-button" disabled={selected?.status !== 'running'} aria-label={t('粘贴到终端', 'Paste into terminal')}
          data-tooltip={t('粘贴到终端', 'Paste into terminal')} onClick={() => void paste(controller)}><ClipboardPaste size={14}/></button>
        <button className="icon-button" disabled={!selected} aria-label={t('清空终端', 'Clear terminal')}
          data-tooltip={t('清空终端', 'Clear terminal')} onClick={() => { controller?.terminal.clear(); controller?.terminal.focus(); }}><Eraser size={14}/></button>
      </div>
      <div id={`${prefix}-output`} ref={host} className="terminal-output" role="tabpanel"/>
      {!tabs.length && <p className="terminal-empty">{runtimeId ? t('暂无终端', 'No terminal') : t('请先打开一个会话', 'Open a session first')}</p>}
      <footer className="terminal-footer"><span title={cwd}>{cwd}</span><span>{selected?.status === 'running' ? t('运行中', 'Running')
        : selected?.status === 'starting' ? t('启动中', 'Starting') : selected?.status === 'failed' ? t('异常', 'Failed')
        : selected?.status === 'exited' ? `${t('已退出', 'Exited')} · ${selected.exitCode ?? '--'}` : ''}</span></footer>
    </aside>
  </div>;
  return rightHost && bottomHost ? createPortal(content, mount) : content;
}
