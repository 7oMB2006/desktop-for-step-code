import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ExternalLink, FileText, Folder, Globe, Link2, Plus, RefreshCw, X } from 'lucide-react';
import type { FilePreviewData, Message, TerminalSnapshot } from './contracts';
import { FilePreviewPanel } from './FilePreviewPanel';
import { MAX_FILE_PREVIEW_TABS, type FilePreviewTab } from './file-preview-interaction';
import type { SshWorkbench } from './ssh-workbench';
import { ReviewPanel } from './ReviewPanel';
import { TerminalPanel, type RemoteTerminalTransport } from './TerminalPanel';
import type { PanelPreferences } from './panel-preferences';
import { RightPanelHandle } from './RightPanelHandle';
import type { SshArgs, SshConnection, SshDirectoryEntry, SshForward, SshOperation, SshProject, SshValue, SshWorkspaceBridge } from './ssh-workspace';
import { createSshTerminalInput } from './ssh-terminal-input';

export type SshTool = 'file' | 'changes' | 'terminal' | 'preview';
export const sshToolIds: Record<SshTool, string> = {
  file: 'ssh-file-panel', changes: 'ssh-review-panel', terminal: 'ssh-terminal-panel', preview: 'ssh-preview-panel',
};
type ToolProps = {
  fileMemory: SshWorkbench['fileMemory'];
  bridge: SshWorkspaceBridge; connection: SshConnection; project: SshProject; tool: SshTool;
  live: (connectionId: string, projectId: string) => boolean; language: 'zh' | 'en';
  messages: Message[]; busy: boolean; onClose: () => void; report: (error: unknown) => void;
  overlay: boolean; expanded: boolean; setExpanded: (expanded: boolean) => void;
  width: 'standard' | 'wide'; onWidthChange: (width: 'standard' | 'wide') => void;
  preferences: PanelPreferences; onPreference: (value: Partial<PanelPreferences>) => void;
  onBlocked: (blocked: boolean) => void;
  openBrowser: (forward: string) => Promise<void>;
  bottomHost: React.RefObject<HTMLDivElement | null>; rightHost: React.RefObject<HTMLDivElement | null>;
};
type ProjectOp = Extract<SshOperation, `file.${string}` | `git.${string}` | `terminal.${string}`>;
type ProjectCall = <Op extends ProjectOp>(op: Op, args: Omit<SshArgs<Op>, 'epoch' | 'projectId'>) =>
  Promise<SshValue<Op>>;

const terminalStateKey = (terminal: TerminalSnapshot) => JSON.stringify(
  [terminal.title, terminal.status, terminal.cols, terminal.rows, terminal.exitCode],
);
function remoteTerminal(call: ProjectCall, report: ToolProps['report'], language: ToolProps['language']): RemoteTerminalTransport {
  const input = createSshTerminalInput(
    () => call('terminal.list', {}),
    (terminalId, seq, data) => call('terminal.write', { terminalId, seq, data }),
    () => report(language === 'zh' ? '未能确认终端输入。未发送的输入已丢弃，不会重发；请核对远端终端。'
      : 'Terminal input could not be confirmed. Unsent input was discarded and will not be replayed. Check the remote terminal.'),
  );
  return {
    terminalList: input.list,
    terminalCreate: async () => {
      const snapshot = await call('terminal.create', { actionId: crypto.randomUUID(), cols: 80, rows: 24 });
      input.remember(snapshot);
      return snapshot;
    },
    terminalWrite: input.write,
    terminalResize: async (terminalId, cols, rows) => { await call('terminal.resize', { terminalId, cols, rows }); },
    terminalClose: async terminalId => { await call('terminal.close', { terminalId }); },
    onTerminalEvent(receive) {
      const disposeInput = input.activate();
      const seen = new Map<string, { seq: number; state: string }>();
      let listening = true;
      let timer: ReturnType<typeof setTimeout>;
      let failed = false;
      const tick = async () => {
        try {
          const snapshots = await input.list();
          if (!listening) return;
          const ids = new Set(snapshots.map(terminal => terminal.id));
          for (const [id] of seen) if (!ids.has(id)) { seen.delete(id); receive({ type: 'closed', id }); }
          for (const terminal of snapshots) {
            const previous = seen.get(terminal.id);
            const state = terminalStateKey(terminal);
            if (!previous) receive({ type: 'snapshot', terminal });
            else {
              if (previous.state !== state) receive({ type: 'state', terminal });
              for (const chunk of terminal.chunks) if (chunk.seq > previous.seq) receive({ type: 'data', id: terminal.id, ...chunk });
            }
            seen.set(terminal.id, { state, seq: Math.max(previous?.seq ?? 0, terminal.chunks.at(-1)?.seq ?? 0) });
          }
          failed = false;
        } catch (error) {
          if (listening && !failed) { report(error); failed = true; }
        }
        if (listening) timer = setTimeout(tick, failed ? 1500 : 420);
      };
      timer = setTimeout(tick, 420);
      return () => { listening = false; clearTimeout(timer); disposeInput(); };
    },
  };
}

const fileLanguages: Record<string, string> = {
  c: 'c', cpp: 'cpp', css: 'css', go: 'go', h: 'c', hpp: 'cpp', html: 'xml', js: 'javascript',
  json: 'json', jsx: 'javascript', md: 'markdown', mjs: 'javascript', py: 'python', rb: 'ruby',
  rs: 'rust', sh: 'shell', sql: 'sql', ts: 'typescript', tsx: 'typescript', xml: 'xml', yaml: 'yaml', yml: 'yaml',
};
function RemoteFilePanel({ call, project, fileMemory, language, report, onClose, overlay, expanded, setExpanded, width, onWidthChange }: ToolProps & { call: ProjectCall }) {
  const [file, setFile] = useState<FilePreviewData>();
  const [tabs, setTabs] = useState(fileMemory.tabs);
  const [active, setActive] = useState(fileMemory.active);
  const [directory, setDirectory] = useState(fileMemory.directory);
  const [showTree, setShowTree] = useState(fileMemory.showTree);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  useLayoutEffect(() => {
    Object.assign(fileMemory, { tabs, active, directory, showTree });
  }, [fileMemory, tabs, active, directory, showTree]);
  const [rows, setRows] = useState<SshDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [reading, setReading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  useEffect(() => {
    if (!showTree) return;
    let live = true;
    setRows([]); setLoading(true); setLoaded(false);
    void call('file.list', { path: directory }).then(entries => {
      if (!live) return;
      setRows(entries); setLoaded(true);
    }).catch(error => { if (live) report(error); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [call, directory, showTree, reload, report]);
  const read = async (path: string, fromPicker = false) => {
    const existing = tabs.find(tab => tab.key === path);
    if (!existing && tabs.length >= MAX_FILE_PREVIEW_TABS) {
      report(t('文件标签已满，请先关闭一个标签。', 'File tab limit reached. Close a tab first.'));
      return;
    }
    const token = ++request.current;
    setReading(true);
    if (!fromPicker) { setActive(path); setFile(undefined); setFailed(false); }
    try {
      const value = await call('file.read', { path });
      if (token !== request.current) return;
      const hint = value.name.split('.').at(-1)?.toLowerCase() ?? '';
      if (!existing) setTabs(current => [...current, { key: path, name: value.name, path,
        target: { runtimeId: project.id, path } }]);
      setFile({ ...value, id: path, mode: 'text', language: fileLanguages[hint] });
      setActive(path); setFailed(false); setShowTree(false);
    } catch (error) {
      if (token !== request.current) return;
      if (fromPicker) report(error);
      else setFailed(true);
    } finally { if (token === request.current) setReading(false); }
  };
  useLayoutEffect(() => {
    if (active && !showTree) void read(active);
    return () => { request.current++; };
  }, [call]);
  const browse = () => {
    request.current++;
    setReading(false);
    if (showTree && active && file?.id !== active) void read(active);
    setShowTree(!showTree);
  };
  const close = (key: string) => {
    const index = tabs.findIndex(tab => tab.key === key);
    const remaining = tabs.filter(tab => tab.key !== key);
    setTabs(remaining);
    if (key !== active) return;
    const next = remaining[index] ?? remaining[index - 1];
    if (next) void read(next.key);
    else {
      request.current++;
      setActive(undefined); setFile(undefined); setReading(false); setFailed(false);
    }
  };
  const picker = showTree && <section className="ssh-remote-files" aria-label={t('远端文件', 'Remote files')}>
      <header className="right-panel-header"><h2>{t('远端文件', 'Remote files')}</h2>
        <button className="icon-button" type="button" aria-label={t('上级目录', 'Parent folder')} disabled={!directory || loading || reading}
          onClick={() => setDirectory(directory.split('/').slice(0, -1).join('/'))}><ArrowUp size={15}/></button>
        <button className="icon-button" type="button" aria-label={t('刷新目录', 'Refresh folder')} disabled={loading || reading}
          onClick={() => setReload(value => value + 1)}><RefreshCw size={15}/></button>
        <button className="icon-button" type="button" aria-label={t('关闭文件列表', 'Close file list')}
          onClick={browse}><X size={15}/></button>
      </header>
      <code className="ssh-file-directory" title={directory}>{directory || project.cwd}</code>
      <ul aria-busy={loading || reading}>{rows.map(row => {
        const Icon = row.kind === 'directory' ? Folder : FileText;
        return <li key={row.path}><button type="button" disabled={loading || reading} title={row.path} onClick={() => {
          if (row.kind === 'directory') setDirectory(row.path);
          else void read(row.path, true);
        }}><Icon size={15}/><span>{row.name}</span></button></li>;
      })}</ul>
      {loading && <p className="muted" role="status">{t('正在读取目录', 'Reading folder')}</p>}
      {loaded && !rows.length && <p className="muted">{t('空目录', 'Empty folder')}</p>}
    </section>;
  return <FilePreviewPanel file={file} owner={project.id} tabs={tabs} active={active} loading={reading}
    loadError={failed ? t('无法读取远端文件。', 'Could not read the remote file.') : undefined}
    open replaced={false} overlay={overlay} expanded={expanded} language={language}
    onSelectTab={async (tab: FilePreviewTab) => { if (tab.key !== active || failed) await read(tab.key); }}
    onCloseTab={close} clearDropIssues={() => {}}
    width={width} onWidthChange={onWidthChange} onClose={onClose} onToggleExpanded={() => setExpanded(!expanded)}
    onError={report} remote={{ picker, memory: fileMemory, browse, refresh: value => read(value.id) }}/>;
}

function PortForwardPanel({ bridge, connection, live, project, language, report, onClose, openBrowser }: ToolProps) {
  const [forwards, setForwards] = useState<SshForward[]>([]);
  const [port, setPort] = useState('');
  const [pending, setPending] = useState(false);
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const refresh = async () => {
    const values = await bridge.forwards(connection.id);
    if (live(connection.id, project.id)) setForwards(values);
  };
  useEffect(() => {
    let current = true;
    void bridge.forwards(connection.id).then(values => { if (current) setForwards(values); })
      .catch(error => { if (current) report(error); });
    return () => { current = false; };
  }, [bridge, connection.id, report]);
  const run = async (task: () => Promise<unknown>) => {
    if (pending || !live(connection.id, project.id)) return;
    setPending(true);
    try { await task(); await refresh(); }
    catch (error) { if (live(connection.id, project.id)) report(error); }
    finally { setPending(false); }
  };
  const valid = /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
  return <aside className="ssh-forward-panel right-inspector-surface" id={sshToolIds.preview} aria-label={t('端口转发', 'Port forwarding')}>
    <header className="right-panel-header"><h2>{t('端口转发', 'Port forwarding')}</h2>
      <button className="icon-button" type="button" aria-label={t('刷新转发', 'Refresh forwards')} disabled={pending}
        onClick={() => void run(refresh)}><RefreshCw size={15}/></button>
      <button className="icon-button" type="button" aria-label={t('关闭端口转发', 'Close port forwarding')} onClick={onClose}><X size={16}/></button>
    </header>
    <form className="ssh-forward-form" onSubmit={event => {
      event.preventDefault();
      if (valid) void run(async () => { await bridge.forward(connection.id, Number(port)); setPort(''); });
    }}>
      <label>{t('远端端口', 'Remote port')}<input value={port} inputMode="numeric" maxLength={5} onChange={event => setPort(event.target.value)}/></label>
      <button type="submit" disabled={!valid || pending}><Plus size={15}/>{t('转发端口', 'Forward port')}</button>
    </form>
    <ul className="ssh-forward-list">{forwards.map(item => <li className="resource-row" key={item.id}>
      <Link2 size={16}/><div><strong>{`127.0.0.1:${item.remotePort}  \u2192  127.0.0.1:${item.localPort}`}</strong><small>{item.url}</small></div>
      <button className="icon-button" type="button" aria-label={t('在内置浏览器打开', 'Open in built-in browser')} data-tooltip={t('在内置浏览器打开', 'Open in built-in browser')}
        disabled={pending} onClick={() => void run(() => openBrowser(item.id))}><Globe size={15}/></button>
      <button className="icon-button" type="button" aria-label={t('打开预览', 'Open preview')} data-tooltip={t('在外部浏览器打开', 'Open in external browser')}
        disabled={pending} onClick={() => void run(() => bridge.openPreview(connection.id, item.id))}><ExternalLink size={15}/></button>
      <button className="icon-button" type="button" aria-label={t('停止转发', 'Stop forward')} data-tooltip={t('停止转发', 'Stop forward')}
        disabled={pending} onClick={() => void run(() => bridge.unforward(connection.id, item.id))}><X size={15}/></button>
    </li>)}</ul>
    {!forwards.length && <p className="muted ssh-tool-empty">{t('没有活动转发', 'No active forwards')}</p>}
    <p className="muted ssh-tool-empty">{t('仅本机环回地址可访问', 'Accessible only from this computer')}</p>
  </aside>;
}

export function SshWorkspaceTools(props: ToolProps) {
  const { bridge, connection, project, live, tool, language, messages, busy, report, onClose } = props;
  const { expanded, setExpanded, width, onWidthChange, overlay, preferences, onPreference } = props;
  const call = useMemo<ProjectCall>(() => async (op, args) => {
    if (!live(connection.id, project.id)) throw new Error('SSH workspace is not active');
    return bridge.call(connection.id, op, { ...args, epoch: connection.epoch, projectId: project.id } as SshArgs<typeof op>);
  }, [bridge, connection, live, project.id]);
  const remote = useMemo(() => ({
    platform: connection.platform,
    diff: (base?: string) => call('git.diff', { base }),
    fileDiff: (base: string, path: string) => call('git.fileDiff', { base, path }),
  }), [call, connection.platform]);
  const terminal = useMemo(() => remoteTerminal(call, report, language), [call, report, language]);
  const toolProps = { open: true, overlay, replaced: false, expanded, onToggleExpanded: () => setExpanded(!expanded),
    width, onWidthChange, language, onClose, onError: report };
  const resize = (value: 'standard' | 'wide' | 'fullscreen') => {
    if (value !== 'fullscreen') onWidthChange(value);
    setExpanded(value === 'fullscreen');
  };
  return <div className="ssh-tool-region" data-tool={tool}>
    {tool === 'terminal' && <TerminalPanel {...toolProps} runtimeId={project.id} cwd={project.cwd}
      bottomHost={props.bottomHost} rightHost={props.rightHost} dock={preferences.terminalDock} height={preferences.terminalHeight}
      onDockChange={terminalDock => { setExpanded(false); onPreference({ terminalDock }); }}
      onHeightChange={terminalHeight => onPreference({ terminalHeight })} onResizeActive={props.onBlocked}
      remote={{ transport: terminal, label: language === 'zh' ? '远端 Shell' : 'Remote shell' }}/>}
    {tool === 'changes' && <ReviewPanel {...toolProps} runtimeId={project.id} remote={remote} messages={messages} busy={busy}
      layout={preferences.diffLayout} onLayoutChange={diffLayout => onPreference({ diffLayout })} onWidthChange={resize}/>}
    {tool === 'file' && <RemoteFilePanel {...props} call={call}/>}
    {tool === 'preview' && <div className={`summary-track${overlay ? '' : ' is-docked'}`}><PortForwardPanel {...props}/></div>}
    {tool !== 'preview' && !(tool === 'terminal' && preferences.terminalDock === 'bottom' && !expanded) &&
      <RightPanelHandle panel={tool} language={language} onClose={onClose} onBlocked={props.onBlocked}
        standard={tool === 'file' ? 540 : 500} wide value={expanded ? 'fullscreen' : width} onChange={resize}/>}
  </div>;
}
