import { useEffect, useId, useRef, useState } from 'react';
import { Archive, ArrowRight, ChevronLeft, ChevronRight, ArrowRightLeft, Eye, FolderOpen, RefreshCw, Search, Square, AlertCircle, MessageSquare, X } from 'lucide-react';
import type { SessionImportBridge, ImportCandidate, ImportPreview, ImportJob, ImportScanResult, ImportSelection, ImportSource } from './session-import';
import { importSourceNames, importWarning } from './session-import';
import { DisclosureChevron } from './DisclosureChevron';
import { ImportConfirmation } from './ImportConfirmation';
import { SkillMigrationSettings, type SkillReviewSelection } from './SkillMigrationSettings';
import { hasLocalSkills, type SkillMigrationBridge, type SkillMigrationResult, type SkillMigrationScan, type SkillMigrationSelection } from './skill-migration';
import { ProviderPresetMark } from './ProviderBrand';
import dshMark from './assets/migration/dsh.svg';
import openCodeDark from './assets/migration/opencode-dark.svg';
import openCodeLight from './assets/migration/opencode-light.svg';
import stepCliMark from './assets/migration/step-cli.png';
import zcodeMark from './assets/migration/zcode.png';
import './provider-settings.css';
import './session-import.css';

const PAGE_SIZE = 20;
const HISTORY_PAGE_SIZE = 5;
const emptySkillSelection: SkillReviewSelection = { count: 0, ready: [] };
type ExternalSource = Exclude<ImportSource, 'dfsc'>;
type ScanGroup = 'sessions' | 'skills';
const sources: { id: ExternalSource; description: readonly [string, string] }[] = [
  { id: 'step-cli', description: ['本机会话或 JSONL v3 导出', 'Local history or JSONL v3 export'] },
  { id: 'codex', description: ['本机会话或指定目录', 'Local history or a chosen directory'] },
  { id: 'claude-code', description: ['本机会话或 projects 目录', 'Local history or a projects directory'] },
  { id: 'opencode', description: ['本机会话或 JSON 导出', 'Local history or JSON export'] },
  { id: 'dsh', description: ['本机会话或 ZIP 导出', 'Local history or ZIP export'] },
  { id: 'zcode', description: ['本机 CLI 会话或 SQLite 快照', 'Local CLI history or SQLite snapshot'] },
];
const defaultSourceHints: Partial<Record<ImportSource, readonly [string, string]>> = {
  codex: ['默认：CODEX_HOME 或 ~/.codex', 'Default: CODEX_HOME or ~/.codex'],
  'claude-code': ['默认：Claude projects 目录', 'Default: Claude projects directory'],
  'step-cli': ['默认：~/.stepcode/agent/sessions', 'Default: ~/.stepcode/agent/sessions'],
  opencode: ['默认：OpenCode 本机数据库', 'Default: local OpenCode database'],
  dsh: ['默认：DSH_HOME/sessions 或 ~/.dsh/sessions', 'Default: DSH_HOME/sessions or ~/.dsh/sessions'],
  zcode: ['默认：~/.zcode/cli/db/db.sqlite', 'Default: ~/.zcode/cli/db/db.sqlite'],
};

function SourceMark({ source }: { source: ExternalSource }) {
  if (source === 'codex' || source === 'claude-code')
    return <ProviderPresetMark brand={source === 'codex' ? 'openai' : 'anthropic'} size={28}/>;
  return <span className="migration-catalog-icon" data-source={source} aria-hidden="true">
    {source === 'opencode' ? <>
      <img className="migration-mark-light" src={openCodeLight} alt="" draggable={false}/>
      <img className="migration-mark-dark" src={openCodeDark} alt="" draggable={false}/>
    </> : <img src={{ dsh: dshMark, 'step-cli': stepCliMark, zcode: zcodeMark }[source]} alt="" draggable={false}/>}
  </span>;
}

function ImportJobRecord({ job, language, status, pending, stopping, onCancel, onOpen }: {
  job: ImportJob; language: string; status: string; pending: boolean; stopping: boolean;
  onCancel(): void; onOpen(id: string): void;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [disclosure, setDisclosure] = useState<{ status: ImportJob['status']; expanded: boolean }>();
  const expanded = disclosure?.status === job.status ? disclosure.expanded : job.status === 'running';
  const detailsId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded && details.current?.contains(document.activeElement)) trigger.current?.focus();
  }, [expanded]);
  const imported = job.results.filter(result => result.status === 'imported').length;
  const skipped = job.results.filter(result => result.status === 'skipped').length;
  const failed = job.results.filter(result => result.status === 'failed').length;
  return <div className="import-job">
    <header>
      <button type="button" className="import-job-trigger" ref={trigger}
        aria-expanded={expanded} aria-controls={detailsId}
        onClick={() => setDisclosure({ status: job.status, expanded: !expanded })}>
        <MessageSquare size={15}/><strong>{status}</strong>
        <span>{job.results.filter(result => result.candidateId).length} / {job.total}</span>
        <span className="import-sources-chevron"><DisclosureChevron/></span>
      </button>
      {job.status === 'running' && <button type="button" disabled={pending || stopping} onClick={onCancel}><Square size={12}/>{t('停止剩余导入', 'Stop remaining imports')}</button>}
    </header>
    <div className="import-job-summary">
      <time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-GB')}</time>
      <span>{t(`已导入 ${imported} · 跳过 ${skipped}`, `${imported} imported · ${skipped} skipped`)}</span>
      {failed > 0 && <span className="import-error">{t(`失败 ${failed}`, `${failed} failed`)}</span>}
    </div>
    <div id={detailsId} ref={details} className={`import-sources-details${expanded ? ' is-expanded' : ''}`}
      inert={!expanded} aria-hidden={!expanded}><div>
      <ul className="import-job-results" tabIndex={expanded ? 0 : -1}
        aria-label={t('导入明细', 'Import details')}>
        {job.results.map((result, index) => <li key={`${result.candidateId}:${index}`}>
          <span className="import-result-title">{result.title || t('会话', 'Session')}</span>
          <span className={result.status === 'failed' ? 'import-error' : 'muted'}>{result.status === 'imported' ? t('已导入', 'Imported') : result.status === 'skipped' ? t('已有相同副本', 'Copy already exists') : t('导入失败', 'Import failed')}</span>
          {result.error && <small>{t('请检查目标目录、源格式与磁盘空间后重试。', 'Check the destination, source format and disk space before retrying.')}</small>}
          {result.warning && <small>{t('副本已保存，索引刷新失败。', 'Copy saved; index refresh failed.')}</small>}
          {result.sessionId && <button type="button" disabled={pending} aria-label={`${t('打开', 'Open')} ${result.title ?? ''}`} data-tooltip={t('打开会话', 'Open session')} onClick={() => onOpen(result.sessionId!)}><ArrowRight size={14}/></button>}
        </li>)}
      </ul>
    </div></div>
  </div>;
}

export function SessionImportSettings({ bridge, skillBridge, language, onOpen }: {
  bridge: SessionImportBridge; skillBridge?: SkillMigrationBridge; language: string; onOpen(id: string): Promise<void>;
}) {
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const [source, setSource] = useState<ImportSource>();
  const [showCatalog, setShowCatalog] = useState(true);
  const [roots, setRoots] = useState<Partial<Record<ImportSource, string>>>({});
  const directory = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const sourceOptionsId = useId();
  const tabsId = useId();
  const [sourceOptions, setSourceOptions] = useState(false);
  const [scanSessions, setScanSessions] = useState(!skillBridge);
  const [scanSkills, setScanSkills] = useState(false);
  const [resultGroup, setResultGroup] = useState<ScanGroup>('sessions');
  const [archived, setArchived] = useState(false);
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [scanned, setScanned] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<ImportScanResult['errors']>([]);
  const [sessionScanFailed, setSessionScanFailed] = useState(false);
  const [skillScan, setSkillScan] = useState<SkillMigrationScan>();
  const [skillScanFailed, setSkillScanFailed] = useState(false);
  const [manualSkills, setManualSkills] = useState(false);
  const [skillSelection, setSkillSelection] = useState(emptySkillSelection);
  const [skillResults, setSkillResults] = useState<SkillMigrationResult[]>([]);
  const [skillRevision, setSkillRevision] = useState(0);
  const [previews, setPreviews] = useState<Record<string, ImportPreview>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState<string>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const resultsToolbar = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [preparing, setPreparing] = useState<{ done: number; total: number }>();
  const [confirmation, setConfirmation] = useState<{ sessions: ImportSelection[]; skills: SkillMigrationSelection[] }>();
  const preparationCancelled = useRef(false);
  const selectPage = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [jobsError, setJobsError] = useState('');
  const [cancelling, setCancelling] = useState<Set<string>>(new Set());
  const alive = useRef(true);
  const revision = useRef(0);
  useEffect(() => {
    alive.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await bridge.importJobs();
        if (!stopped) { setJobs(next.sort((a, b) => b.createdAt.localeCompare(a.createdAt))); setJobsError(''); }
      } catch { if (!stopped) setJobsError(t('无法读取导入记录', 'Could not read import history')); }
      finally { if (!stopped) timer = setTimeout(() => { void poll(); }, 1200); }
    };
    void poll();
    return () => { stopped = true; alive.current = false; revision.current++; clearTimeout(timer); };
  }, [bridge, language]);
  const act = async (operation: () => Promise<void>) => {
    setPending(true); setError('');
    try { await operation(); }
    catch { if (alive.current) setError(t('操作未完成。请检查目录和源格式；预览过期时请重新扫描、预览。', 'Operation failed. Check directories and source format; scan and preview again if the preview expired.')); }
    finally { if (alive.current) setPending(false); }
  };
  const scan = () => act(async () => {
    if (!source || !(scanSessions || scanSkills)) return;
    const version = ++revision.current;
    const path = roots[source]?.trim();
    const sessionRequest = scanSessions ? bridge.importScan({
      source,
      ...(path ? source === 'codex' ? { codexRoot: path } : source === 'claude-code' ? { claudeRoot: path } : { sourcePath: path } : {}),
      includeArchived: archived,
    }) : undefined;
    const skillRequest = skillBridge && scanSkills
      ? skillBridge.skillMigrationScan(!manualSkills && hasLocalSkills(source) ? source : undefined) : undefined;
    setScanning(true);
    const [sessions, skills] = await Promise.allSettled([sessionRequest, skillRequest]);
    if (!alive.current || version !== revision.current) return;
    setScanning(false);
    if (sessionRequest) {
      setCandidates(sessions.status === 'fulfilled' ? sessions.value?.candidates ?? [] : []);
      setSourceErrors(sessions.status === 'fulfilled' ? sessions.value?.errors ?? [] : []);
      setSessionScanFailed(sessions.status === 'rejected');
      setScanned(true);
      setPreviews({}); setSelected(new Set()); setDestinations({}); setCurrent(undefined);
      setPage(1); setQuery('');
    }
    // A cancelled directory picker leaves the existing review intact.
    const skillsUpdated = skillRequest && (skills.status === 'rejected' || skills.value);
    if (skillsUpdated) {
      replaceSkillScan(skills.status === 'fulfilled' ? skills.value ?? undefined : undefined);
      setSkillScanFailed(skills.status === 'rejected');
    }
    if (sessionRequest || skillsUpdated) setSourceOptions(false);
  });
  const replaceSkillScan = (result?: SkillMigrationScan) => {
    setSkillScan(result); setSkillSelection(emptySkillSelection); setSkillResults([]);
    setSkillRevision(value => value + 1);
  };
  const chooseSource = (kind: 'directory' | 'file') => act(async () => {
    if (!source) return;
    const path = await bridge.importChooseSource(kind);
    if (alive.current && path) setRoots(old => ({ ...old, [source]: path }));
  });
  const openSource = (value: ImportSource) => {
    if (source !== value) {
      setCandidates([]); setSourceErrors([]); setScanned(false); setSelected(new Set());
      setPreviews({}); setDestinations({}); setCurrent(undefined); setQuery(''); setPage(1); setError('');
      setSessionScanFailed(false); replaceSkillScan(); setManualSkills(false); setSkillScanFailed(false);
      setSourceOptions(value === 'dfsc'); setScanSessions(!skillBridge); setScanSkills(false); setResultGroup('sessions');
    }
    setSource(value); setShowCatalog(false);
    requestAnimationFrame(() => heading.current?.focus());
  };
  const backToCatalog = () => {
    setShowCatalog(true);
    requestAnimationFrame(() => directory.current?.querySelector<HTMLButtonElement>(`[data-import-source="${source}"]`)?.focus());
  };
  const defaultDestination = (candidate: ImportCandidate) => candidate.requiresDestination ? '' : candidate.cwd;
  const preview = (candidate: ImportCandidate) => act(async () => {
    const version = revision.current;
    const value = await bridge.importPreview(candidate.id);
    if (!alive.current || version !== revision.current) return;
    setPreviews(old => ({ ...old, [candidate.id]: value }));
    setDestinations(old => ({ ...old, [candidate.id]: old[candidate.id] ?? defaultDestination(value) }));
    setCurrent(candidate.id);
    requestAnimationFrame(() => previewHeading.current?.focus());
  });
  const choose = (id: string) => act(async () => {
    const path = await bridge.importChooseDirectory();
    if (alive.current && path) setDestinations(old => ({ ...old, [id]: path }));
  });
  const chooseForSelection = () => act(async () => {
    const path = await bridge.importChooseDirectory();
    if (alive.current && path) setDestinations(old => ({ ...old, ...Object.fromEntries([...selected].map(id => [id, path])) }));
  });
  const start = () => act(async () => {
    const version = revision.current;
    const ids = scanSessions ? [...selected] : [];
    const skills = scanSkills ? skillSelection.ready : [];
    if (skills === null || !ids.length && !skills.length) return;
    preparationCancelled.current = false;
    if (ids.length) setPreparing({ done: 0, total: ids.length });
    const selections: ImportSelection[] = [];
    try {
      for (const id of ids) {
        if (!alive.current || version !== revision.current || preparationCancelled.current) return;
        const value = previews[id] ?? await bridge.importPreview(id);
        if (!alive.current || version !== revision.current || preparationCancelled.current) return;
        const cwd = destinations[id] ?? defaultDestination(value);
        setPreviews(old => ({ ...old, [id]: value }));
        setDestinations(old => ({ ...old, [id]: old[id] ?? defaultDestination(value) }));
        if (!cwd.trim()) {
          setResultGroup('sessions');
          setCurrent(id);
          requestAnimationFrame(() => previewHeading.current?.focus());
          setError(t(`请为“${value.title}”选择目标项目目录后重试。`, `Choose a destination project directory for "${value.title}" and try again.`));
          return;
        }
        selections.push({ candidateId: id, fingerprint: value.fingerprint, cwd });
        setPreparing({ done: selections.length, total: ids.length });
      }
    } finally {
      if (alive.current) setPreparing(undefined);
    }
    if (!alive.current || version !== revision.current || preparationCancelled.current) return;
    setConfirmation({ sessions: selections, skills });
  });
  const importReviewed = async (addProjects: boolean) => {
    if (!confirmation) return;
    setPending(true);
    const failed: string[] = [];
    try {
      if (confirmation.skills.length && skillBridge) {
        try {
          const results = await skillBridge.skillMigrationApply(confirmation.skills);
          if (alive.current)
            setSkillResults(old => [...old.filter(item => !results.some(result => result.id === item.id)), ...results]);
        } catch { failed.push(t('未能导入 Skills，请检查当前任务与来源目录后重试。', 'Could not import skills. Check active tasks and the source directory before retrying.')); }
      }
      if (confirmation.sessions.length) {
        try {
          const job = await bridge.importStart(confirmation.sessions, { addProjects });
          if (alive.current) {
            setJobs(old => [job, ...old.filter(item => item.id !== job.id)]);
            setHistoryPage(1); setSelected(new Set());
          }
        } catch { failed.push(t('未能启动会话导入，请检查目标目录后重试。', 'Could not start session import. Check the destination directories before retrying.')); }
      }
      if (alive.current) {
        setError(failed.join(' '));
        setConfirmation(undefined);
      }
    } finally { if (alive.current) setPending(false); }
  };
  const cancel = (id: string) => act(async () => {
    await bridge.importCancel(id);
    if (alive.current) setCancelling(old => new Set([...old, id]));
  });
  const activePreview = current ? previews[current] : undefined;
  const finishedJobs = jobs.filter(job => job.status !== 'running');
  const historyPages = Math.max(1, Math.ceil(finishedJobs.length / HISTORY_PAGE_SIZE));
  const currentHistoryPage = Math.min(historyPage, historyPages);
  const historyOffset = (currentHistoryPage - 1) * HISTORY_PAGE_SIZE;
  const visibleJobs = [...jobs.filter(job => job.status === 'running'),
    ...finishedJobs.slice(historyOffset, historyOffset + HISTORY_PAGE_SIZE)];
  const filtered = candidates.filter(candidate =>
    `${candidate.title} ${previews[candidate.id]?.title ?? ''} ${candidate.cwd} ${candidate.sessionId}`.toLowerCase().includes(query.toLowerCase()));
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const offset = (currentPage - 1) * PAGE_SIZE;
  const visible = filtered.slice(offset, offset + PAGE_SIZE);
  const hiddenSelected = selected.size - visible.filter(candidate => selected.has(candidate.id)).length;
  const pageSelected = visible.filter(candidate => selected.has(candidate.id)).length;
  const pageFullySelected = visible.length > 0 && pageSelected === visible.length;
  const pageAdditions = visible.length - pageSelected;
  const allAdditions = filtered.filter(candidate => !selected.has(candidate.id)).length;
  useEffect(() => { if (selectPage.current) selectPage.current.indeterminate = pageSelected > 0 && !pageFullySelected; }, [pageSelected, pageFullySelected]);
  const addSelection = (items: ImportCandidate[]) => setSelected(old => {
    const next = new Set(old);
    for (const item of items) next.add(item.id);
    return next.size <= 100 ? next : old;
  });
  const toggleSelection = (id: string) => setSelected(old => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id);
    else if (next.size < 100) next.add(id);
    return next;
  });
  const sourceName = (value: string) => value === 'dfsc' ? t('旧 DFSC 档案', 'Previous DFSC archive')
    : importSourceNames[value as ImportSource] ?? value;
  const jobStatus = (job: ImportJob) => ({
    running: cancelling.has(job.id) ? t('正在停止', 'Stopping') : t('导入中', 'Importing'),
    completed: t('已结束', 'Finished'), cancelled: t('已取消', 'Cancelled'), interrupted: t('已中断', 'Interrupted'),
  }[job.status]);
  const customSource = source ? Boolean(roots[source]?.trim()) : false;
  const showSessions = scanSessions && scanned;
  const showSkills = scanSkills && Boolean(skillScan || skillScanFailed);
  const activeGroup = showSessions && showSkills ? resultGroup : showSkills ? 'skills' : 'sessions';
  const selectedSessions = scanSessions ? selected.size : 0;
  const selectedSkills = scanSkills ? skillSelection.count : 0;
  const hasSelection = selectedSessions + selectedSkills > 0;
  const optionsExpanded = sourceOptions && (scanSessions || scanSkills);
  const goToPage = (next: number) => {
    setPage(next);
    resultsToolbar.current?.scrollIntoView({ block: 'start' });
  };
  const dbBusy = sourceErrors.some(issue => issue.code === 'database-busy');
  const sourceMissing = sourceErrors.some(issue => issue.code === 'not-found');
  const unreadableCount = sourceErrors.filter(issue => !issue.code).length;
  return <section className="session-import-settings" aria-label={skillBridge ? t('迁移来源', 'Migration sources') : t('会话迁移', 'Session migration')}>
    {confirmation && <ImportConfirmation selections={confirmation.sessions} skills={confirmation.skills} language={language}
      onCancel={() => setConfirmation(undefined)} onConfirm={importReviewed}/>}
    {showCatalog && skillBridge && <h3>{t('迁移中心', 'Migration center')}</h3>}
    {showCatalog && <div ref={directory} className="provider-preset-picker migration-catalog">
      <h4>{skillBridge ? t('选择迁移来源', 'Choose a migration source') : t('选择会话来源', 'Choose a session source')}</h4>
      <div className="provider-preset-grid">
        {Array.from({ length: Math.ceil(sources.length / 2) }, (_, index) => sources.slice(index * 2, index * 2 + 2)).map(row =>
          <div key={row[0].id} className="provider-preset-row">
            {row.map(item => <button type="button" key={item.id} data-import-source={item.id} className="provider-preset-tile" disabled={pending}
              onClick={() => openSource(item.id)}>
              <SourceMark source={item.id}/>
              <span className="provider-preset-label"><strong>{sourceName(item.id)}</strong><small>{item.description[zh ? 0 : 1]}</small></span>
              <DisclosureChevron/>
            </button>)}
          </div>)}
      </div>
      <section className="migration-legacy-source" aria-label={t('旧版档案', 'Previous archives')}>
        <h4>{t('旧版档案', 'Previous archives')}</h4>
        <button type="button" className="provider-preset-variant" data-import-source="dfsc"
          disabled={pending} onClick={() => openSource('dfsc')}>
          <span className="migration-catalog-icon" aria-hidden="true"><Archive size={16}/></span>
          <span className="provider-preset-label">
            <strong>{t('从旧 DFSC 档案导入', 'Import from a previous DFSC archive')}</strong>
            <small>{t('旧数据目录或原生 JSONL v3', 'Previous data directory or native JSONL v3')}</small>
          </span>
          <DisclosureChevron/>
        </button>
      </section>
    </div>}
    {source && <div className="migration-source-pane" hidden={showCatalog} onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || pending) return;
      event.stopPropagation(); backToCatalog();
    }}>
    <nav className="migration-source-heading" aria-label={t('迁移路径', 'Migration breadcrumb')}>
      <button type="button" aria-label={t('返回来源目录', 'Back to sources')} disabled={pending} onClick={backToCatalog}
        >{skillBridge ? t('迁移中心', 'Migration center') : t('会话迁移', 'Session migration')}</button>
      <span aria-hidden="true">/</span>
      <h3 ref={heading} tabIndex={-1} aria-current="page">{sourceName(source)}</h3>
    </nav>
    <div className="migration-scan-toolbar">
      {skillBridge && <fieldset className="migration-scan-scope" disabled={pending}>
        <legend>{t('扫描范围', 'Scan scope')}</legend>
        <label><input type="checkbox" checked={scanSessions} onChange={event => {
          setScanSessions(event.target.checked);
          if (event.target.checked && source === 'dfsc' && !customSource) setSourceOptions(true);
        }}/>{t('会话', 'Sessions')}</label>
        <label><input type="checkbox" checked={scanSkills} onChange={event => setScanSkills(event.target.checked)}/>Skills</label>
      </fieldset>}
      <div className="migration-scan-actions">
        <button type="button" className="migration-quiet-action" aria-expanded={optionsExpanded} aria-controls={sourceOptionsId}
          disabled={pending || !(scanSessions || scanSkills)} onClick={() => setSourceOptions(value => !value)}>
          {t('来源选项', 'Source options')}<DisclosureChevron/>
        </button>
        <button type="button" className={hasSelection ? undefined : 'primary'}
          disabled={pending || !(scanSessions || scanSkills) || scanSessions && source === 'dfsc' && !customSource}
          onClick={() => void scan()}><RefreshCw size={15}/>{scanning ? t('扫描中…', 'Scanning…') : t('扫描所选', 'Scan selected')}</button>
      </div>
    </div>
    <div id={sourceOptionsId} className={`import-sources-details${optionsExpanded ? ' is-expanded' : ''}`}
      inert={!optionsExpanded}>
      <div><div className="import-sources">
        {scanSessions && <>
          <label className="migration-source-location">{skillBridge ? t('会话来源位置', 'Session source location') : t('来源位置', 'Source location')}
            <input value={roots[source] ?? ''} disabled={pending} placeholder={defaultSourceHints[source]?.[zh ? 0 : 1]}
              onChange={event => { const { value } = event.target; setRoots(old => ({ ...old, [source]: value })); }}/>
          </label>
          <div className="migration-source-row">
            <button type="button" disabled={pending} onClick={() => void chooseSource('directory')}><FolderOpen size={15}/>{t('选择目录', 'Choose directory')}</button>
            <button type="button" disabled={pending} onClick={() => void chooseSource('file')}><FolderOpen size={15}/>{t('选择来源文件', 'Choose source file')}</button>
          </div>
          {source === 'dsh' && <p className="muted">{t('仅导入根会话，ZIP 中的附件和子会话不会随之迁移。', 'Only the root conversation is imported. ZIP attachments and child sessions are omitted.')}</p>}
          {source === 'codex' && <label className="import-checkbox"><input type="checkbox" checked={archived} disabled={pending} onChange={e => setArchived(e.target.checked)}/>{t('包含 Codex 归档会话', 'Include archived Codex sessions')}</label>}
        </>}
        {scanSkills && (hasLocalSkills(source) ? <label className="import-checkbox">
          <input type="checkbox" checked={manualSkills} disabled={pending} onChange={event => setManualSkills(event.target.checked)}/>
          {t('扫描时选择 Skills 目录', 'Choose a Skills directory when scanning')}</label>
          : <p className="muted">{t('旧档案没有默认 Skills 目录。', 'Previous archives have no default Skills directory.')}</p>)}
      </div></div>
    </div>
    {error && <p className="import-error" role="alert"><AlertCircle size={15}/>{error}</p>}
    {(showSessions || showSkills) && <div className="migration-results-bar">
      {showSessions && showSkills ? <div className="text-tabs migration-result-tabs" role="tablist" aria-label={t('扫描结果', 'Scan results')}>
        {(['sessions', 'skills'] as const).map(group => <button type="button" key={group} role="tab"
          id={`${tabsId}-${group}`} aria-controls={`${tabsId}-${group}-result`} aria-selected={activeGroup === group}
          tabIndex={activeGroup === group ? 0 : -1} onClick={() => setResultGroup(group)} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'sessions' : event.key === 'End' ? 'skills' : group === 'sessions' ? 'skills' : 'sessions';
            setResultGroup(next);
            document.getElementById(`${tabsId}-${next}`)?.focus();
          }}>
          {group === 'sessions' ? t('会话', 'Sessions') : 'Skills'}
          <span>{group === 'sessions' ? candidates.length : skillScan?.candidates.length ?? 0}</span>
        </button>)}
      </div> : <h4>{activeGroup === 'sessions' ? t('会话', 'Sessions') : 'Skills'}</h4>}
      <div className="migration-review-action">
        {hasSelection && <span className="muted" role="status">{t(`已选 ${selectedSessions} 个会话 · ${selectedSkills} 个 Skills`,
          `${selectedSessions} sessions · ${selectedSkills} skills selected`)}</span>}
        {preparing && <button type="button" className="icon-button" aria-label={t('取消准备', 'Cancel preparation')}
          data-tooltip={t('取消准备', 'Cancel preparation')} onClick={() => { preparationCancelled.current = true; }}><Square size={12}/></button>}
        {hasSelection && <button type="button" className="primary"
          disabled={pending || scanSkills && skillSelection.ready === null} onClick={() => void start()}><ArrowRightLeft size={15}/>{preparing
          ? t(`准备中 ${preparing.done} / ${preparing.total}`, `Preparing ${preparing.done} / ${preparing.total}`)
          : selectedSkills ? selectedSessions ? t('导入所选内容', 'Import selection') : t('导入所选 Skills', 'Import selected skills')
          : t('导入所选会话', 'Import selected sessions')}</button>}
      </div>
    </div>}
    <section hidden={!showSessions || activeGroup !== 'sessions'} id={`${tabsId}-sessions-result`}
      role={showSkills ? 'tabpanel' : undefined} aria-labelledby={showSkills ? `${tabsId}-sessions` : undefined}
      aria-label={t('会话', 'Sessions')}>
    {sessionScanFailed && <p className="import-error" role="status">{t('会话扫描未完成，请检查会话来源后重试。', 'Session scanning failed. Check the session source and try again.')}</p>}
    {dbBusy && <p className="import-error" role="status">{t('数据库尚未完成写入。请退出来源应用后重试，或选择独立快照。', 'The database has pending writes. Close the source app and try again, or choose a standalone snapshot.')}</p>}
    {sourceMissing && <p className="muted" role="status">{t('未找到会话来源。可以手动选择目录或文件。', 'No session source found. Choose a directory or file to continue.')}</p>}
    {unreadableCount > 0 && <p className="import-error" role="status">{t(`${unreadableCount} 项未能读取，请检查来源目录或格式。`, `${unreadableCount} items could not be read. Check the source directory or format.`)}</p>}
    {scanned && <div className="import-submit migration-list-toolbar" ref={resultsToolbar}>
      <label className="import-search"><Search size={15}/><input aria-label={t('搜索来源会话', 'Search source sessions')} placeholder={t('搜索会话或项目', 'Search sessions or projects')} value={query} onChange={e => { setQuery(e.target.value); setPage(1); }}/></label>
      <span className="muted import-found">{filtered.length === candidates.length
        ? t(`发现 ${candidates.length} 个会话`, `${candidates.length} sessions found`)
        : t(`匹配 ${filtered.length} / ${candidates.length} 个会话`, `${filtered.length} / ${candidates.length} sessions matched`)}</span>
      <span className="import-selection" role="status">
        <span>{t(`已选 ${selected.size} / 100`, `${selected.size} / 100 selected`)}</span>
        {hiddenSelected > 0 && <small className="muted">{t(`含其他页或筛选外 ${hiddenSelected} 个`, `${hiddenSelected} outside this page or filter`)}</small>}
      </span>
      {selected.size > 0 && <button type="button" className="icon-button import-clear" disabled={pending}
        aria-label={t('清空选择', 'Clear selection')} data-tooltip={t('清空选择', 'Clear selection')}
        onClick={() => setSelected(new Set())}><X size={14}/></button>}
      {selected.size > 0 && candidates.some(item => selected.has(item.id) && item.requiresDestination)
        && <button type="button" disabled={pending} onClick={() => void chooseForSelection()}><FolderOpen size={15}/>{t('为所选设置目标项目', 'Set destination for selected sessions')}</button>}
    </div>}
    {filtered.length > 0 && <div className="import-bulk">
      <label className="import-checkbox"><input type="checkbox" ref={selectPage} checked={pageFullySelected}
        disabled={pending || !pageFullySelected && selected.size + pageAdditions > 100}
        onChange={event => {
          if (event.target.checked) addSelection(visible);
          else setSelected(old => { const next = new Set(old); for (const item of visible) next.delete(item.id); return next; });
        }}/>{t('全选本页', 'Select page')}</label>
      {pageCount > 1 && <button type="button" className="migration-quiet-action" disabled={pending || allAdditions === 0 || selected.size + allAdditions > 100}
        data-tooltip={selected.size + allAdditions > 100 ? t('每批最多导入 100 个会话', 'Up to 100 sessions per batch') : undefined}
        onClick={() => addSelection(filtered)}>{t(`选择全部匹配（${filtered.length}）`, `Select all matches (${filtered.length})`)}</button>}
    </div>}
    {scanned && !filtered.length && !sourceMissing && !dbBusy && !sessionScanFailed && <p className="import-empty">{query
      ? t('没有匹配的会话', 'No matching sessions')
      : t('没有找到可导入的会话。', 'No importable sessions found.')}</p>}
    {filtered.length > 0 && <div className="import-candidates" aria-label={t('来源会话', 'Source sessions')}>
      {visible.map(candidate => {
        const reviewed = previews[candidate.id];
        return <div className={`import-candidate${selected.has(candidate.id) ? ' is-selected' : ''}`} key={candidate.id}>
          <input type="checkbox" aria-label={`${t('选择', 'Select')} ${candidate.title}`} disabled={pending || !selected.has(candidate.id) && selected.size >= 100}
            checked={selected.has(candidate.id)} onChange={e => setSelected(old => { const next = new Set(old); e.target.checked ? next.add(candidate.id) : next.delete(candidate.id); return next; })}/>
          <button type="button" className="import-candidate-title" disabled={pending || !selected.has(candidate.id) && selected.size >= 100}
            aria-pressed={selected.has(candidate.id)} onClick={() => toggleSelection(candidate.id)}>
            <strong>{reviewed?.title || candidate.title}</strong>
            <small>{candidate.archived && t('已归档 · ', 'Archived · ')}{candidate.cwd || t('未记录项目目录', 'No project directory recorded')}</small>
          </button>
          <button type="button" className="icon-button import-candidate-preview" disabled={pending} aria-label={`${t('预览', 'Preview')} ${candidate.title}`}
            data-tooltip={t('预览', 'Preview')} onClick={() => void preview(candidate)}><Eye size={15}/></button>
        </div>;
      })}
    </div>}
    {pageCount > 1 && <nav className="import-pagination" aria-label={t('会话分页', 'Session pages')}>
      <span className="muted" role="status">{t(`显示 ${offset + 1}–${offset + visible.length} / ${filtered.length}`, `${offset + 1}–${offset + visible.length} of ${filtered.length}`)}</span>
      <div>
        <button type="button" disabled={currentPage === 1} aria-label={t('上一页', 'Previous page')}
          data-tooltip={t('上一页', 'Previous page')} onClick={() => goToPage(currentPage - 1)}><ChevronLeft size={15}/></button>
        <span className="import-page-number">{currentPage} / {pageCount}</span>
        <button type="button" disabled={currentPage === pageCount} aria-label={t('下一页', 'Next page')}
          data-tooltip={t('下一页', 'Next page')} onClick={() => goToPage(currentPage + 1)}><ChevronRight size={15}/></button>
      </div>
    </nav>}
    {activePreview && <section className="import-preview" aria-label={t('兼容性预览', 'Compatibility preview')}>
      <h4 ref={previewHeading} tabIndex={-1}>{activePreview.title}</h4>
      <div className="import-preview-meta"><span>{sourceName(activePreview.source)} · {activePreview.version}</span><span>{t(`${activePreview.messageCount} 条消息`, `${activePreview.messageCount} messages`)}</span><span>{t(`${activePreview.toolCount} 次历史工具调用`, `${activePreview.toolCount} historical tool calls`)}</span></div>
      {activePreview.cwd && <p className="muted">{t('原项目：', 'Source project: ')}{activePreview.cwd}</p>}
      {activePreview.warnings.length > 0 && <ul className="import-warnings">{activePreview.warnings.map(warning => <li key={warning.code}>{importWarning(warning.code, language)} ×{warning.count}</li>)}</ul>}
      <pre tabIndex={0}>{activePreview.excerpt || t('无可预览正文', 'No prose preview available')}</pre>
      <label>{t('目标项目目录', 'Destination project directory')}<div className="import-destination"><input aria-label={t('目标项目目录', 'Destination project directory')} value={destinations[activePreview.id] ?? ''} disabled={pending} onChange={e => setDestinations(old => ({ ...old, [activePreview.id]: e.target.value }))}/><button type="button" disabled={pending} aria-label={t('选择目标目录', 'Choose destination directory')} data-tooltip={t('选择目标目录', 'Choose destination directory')} onClick={() => void choose(activePreview.id)}><FolderOpen size={16}/></button></div></label>
      {activePreview.requiresDestination && <p className="muted">{t('原路径仅作为来源信息。导入不会恢复原运行环境。', 'The source path is kept as reference. Import does not restore the original runtime environment.')}</p>}
    </section>}
    </section>
    {skillBridge && <section className="skill-migration" hidden={!showSkills || activeGroup !== 'skills'} id={`${tabsId}-skills-result`}
      role={showSessions ? 'tabpanel' : undefined} aria-labelledby={showSessions ? `${tabsId}-skills` : undefined}
      aria-label={t('Skills 迁移', 'Skills migration')}>
      {skillScanFailed && <p className="import-error" role="status">{t('Skills 扫描未完成，可以选择目录后重试。', 'Skill scanning failed. Choose a directory and try again.')}</p>}
      {skillScan && <SkillMigrationSettings key={skillRevision} bridge={skillBridge} language={language} scan={skillScan}
        results={skillResults} locked={pending} onSelection={setSkillSelection}/>}
    </section>}
    </div>}
    <section className="import-jobs" aria-label={t('导入记录', 'Import history')}>
      <h4>{t('导入记录', 'Import history')}</h4>
      {jobsError && <p role="alert" className="import-error">{jobsError}</p>}
      {!jobs.length && !jobsError && <p className="muted">{t('暂无导入记录', 'No import history')}</p>}
      {visibleJobs.map(job => <ImportJobRecord key={job.id} job={job} language={language}
        status={jobStatus(job)} pending={pending} stopping={cancelling.has(job.id)}
        onCancel={() => void cancel(job.id)} onOpen={id => void act(() => onOpen(id))}/>)}
      {historyPages > 1 && <nav className="import-pagination" aria-label={t('导入记录分页', 'Import history pages')}>
        <span className="muted">{t(`已结束批次 ${historyOffset + 1}–${Math.min(historyOffset + HISTORY_PAGE_SIZE, finishedJobs.length)} / ${finishedJobs.length}`,
          `Finished batches ${historyOffset + 1}–${Math.min(historyOffset + HISTORY_PAGE_SIZE, finishedJobs.length)} of ${finishedJobs.length}`)}</span>
        <div>
          <button type="button" disabled={currentHistoryPage === 1} aria-label={t('上一页记录', 'Previous history page')}
            data-tooltip={t('上一页记录', 'Previous history page')} onClick={() => setHistoryPage(currentHistoryPage - 1)}><ChevronLeft size={15}/></button>
          <span className="import-page-number">{currentHistoryPage} / {historyPages}</span>
          <button type="button" disabled={currentHistoryPage === historyPages} aria-label={t('下一页记录', 'Next history page')}
            data-tooltip={t('下一页记录', 'Next history page')} onClick={() => setHistoryPage(currentHistoryPage + 1)}><ChevronRight size={15}/></button>
        </div>
      </nav>}
    </section>
  </section>;
}
