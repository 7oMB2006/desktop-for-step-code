import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpToLine, Folder, FolderOpen, FolderPlus, Save, X } from 'lucide-react';
import { MAX_PROJECT_SOURCE_FOLDERS, type ProjectSourceEditorState, type ProjectSourceFolders } from './project-source-folders';
import { normalizedWorkspaceKey } from './workspace-key';
import type { DesktopBridge } from './contracts';
import './quit-confirmation.css';
import './project-sources.css';

function projectSourcesError(error: unknown, zh: boolean) {
  const reason = /project-folders:([a-z-]+)/u.exec(String(error))?.[1];
  const messages: Record<string, [string, string]> = {
    changed: ['项目配置已变更，请重新打开编辑窗口。', 'Project settings changed. Reopen this editor.'],
    duplicate: ['这个文件夹已经在列表里。', 'This folder is already in the list.'],
    managed: ['不能添加应用数据或由应用管理的工作区。', 'App data and managed worktrees cannot be added.'],
    'primary-in-use': ['这个文件夹已是另一个项目的目录。可继续作为附加目录使用。', 'This folder belongs to another project. It can still be an extra folder.'],
    'task-workspaces': ['还有独立工作区会话使用当前主目录，暂不能更换主目录。仍可修改附加目录。', 'Isolated worktree conversations still use the current primary folder. You can still edit extra folders.'],
    unavailable: ['文件夹已不可用，请重新选择。', 'This folder is unavailable. Choose it again.'],
    busy: ['项目正在切换或创建会话，请稍后重试。', 'A project or conversation is opening. Try again shortly.'],
  };
  return (reason && messages[reason] || ['无法更新源文件夹，请重试。', 'Could not update source folders. Try again.'])[zh ? 0 : 1];
}

export function ProjectSourcesDialog({ project, name, trigger, language, bridge, onClose, onSaved }: {
  project: string; name: string; trigger?: HTMLElement; language: 'zh' | 'en'; bridge: DesktopBridge;
  onClose: () => void; onSaved: (preferences: Awaited<ReturnType<DesktopBridge['saveProjectSources']>>) => void;
}) {
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const heading = useId();
  const foldersHeading = useId();
  const note = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const [original, setOriginal] = useState<ProjectSourceEditorState>();
  const [folders, setFolders] = useState<ProjectSourceFolders>();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [phase, setPhase] = useState<'load' | 'pick' | 'save' | ''>('load');
  const [error, setError] = useState('');
  const paths = folders ? [folders.primary, ...folders.additional] : [];
  const changed = JSON.stringify(folders) !== JSON.stringify(original?.folders);
  const key = (path: string) => normalizedWorkspaceKey(path, bridge.platform ?? 'win32');

  useEffect(() => {
    const previous = trigger ?? (document.activeElement as HTMLElement | null);
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => { element.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [trigger]);

  useEffect(() => {
    let stale = false;
    setPhase('load');
    setError('');
    void bridge.editProjectSources(project).then(value => {
      if (stale) return;
      setOriginal(value);
      setFolders(value.folders);
    }).catch(error => { if (!stale) setError(projectSourcesError(error, zh)); })
      .finally(() => { if (!stale) setPhase(''); });
    return () => { stale = true; };
  }, [bridge, project, loadAttempt, zh]);

  const addFolder = async () => {
    if (locked.current || !original || !folders) return;
    locked.current = true; setPhase('pick'); setError('');
    try {
      const path = await bridge.chooseProjectSourceFolder(original.editId);
      if (!path) return;
      if (paths.some(value => key(value) === key(path))) throw new Error('project-folders:duplicate');
      setFolders({ ...folders, additional: [...folders.additional, path] });
    } catch (error) { setError(projectSourcesError(error, zh)); }
    finally { locked.current = false; setPhase(''); requestAnimationFrame(() => add.current?.focus({ preventScroll: true })); }
  };
  const save = async () => {
    if (locked.current || !original || !folders || !changed) return;
    locked.current = true; setPhase('save'); setError('');
    try { onSaved(await bridge.saveProjectSources(original.editId, folders)); }
    catch (error) { setError(projectSourcesError(error, zh)); }
    finally { locked.current = false; setPhase(''); }
  };

  return <dialog ref={dialog} className="quit-confirmation project-sources-dialog" role="dialog" aria-labelledby={heading}
    aria-describedby={note} aria-busy={Boolean(phase)} onCancel={event => { event.preventDefault(); if (!locked.current) onClose(); }}
    onKeyDown={event => event.stopPropagation()}>
    <header><h2 id={heading}>{t('编辑项目', 'Edit project')}</h2>
      <button type="button" className="icon-button" aria-label={t('关闭', 'Close')} disabled={phase === 'save' || phase === 'pick'} onClick={onClose}>
        <X size={18}/>
      </button>
    </header>
    <p className="project-sources-name">{name}</p>
    <section aria-labelledby={foldersHeading}>
      <div className="project-sources-heading"><h3 id={foldersHeading}>{t('源文件夹', 'Source folders')}</h3>
        <button type="button" ref={add} disabled={Boolean(phase) || !folders || paths.length >= MAX_PROJECT_SOURCE_FOLDERS}
          onClick={() => void addFolder()}>
          <FolderPlus size={15}/>{t('添加文件夹…', 'Add folder...')}
        </button>
      </div>
      {phase === 'load' && <p role="status" className="muted">{t('正在读取文件夹…', 'Loading folders...')}</p>}
      {!!paths.length && <ul className="project-source-list" aria-label={t('项目源文件夹', 'Project source folders')}>
        {paths.map((path, index) => {
          const unavailable = original?.unavailable.includes(path);
          const primary = index === 0;
          const label = primary ? t('主目录', 'Primary') : t('附加目录', 'Extra');
          return <li key={path} data-source-path={path}>
            {primary ? <FolderOpen size={17}/> : <Folder size={17}/>}
            <div className="project-source-location">
              <strong>{label}{unavailable && <small>{t('不可用', 'Unavailable')}</small>}</strong>
              <code>{path}</code>
            </div>
            {!primary && <div className="project-source-actions">
              <button type="button" className="icon-button" aria-label={`${t('设为主目录', 'Set as primary')}: ${path}`}
                data-tooltip={t('设为主目录', 'Set as primary')} disabled={Boolean(phase) || unavailable} onClick={() => {
                  setFolders({ primary: path, additional: paths.filter(value => value !== path) });
                  setError('');
                  requestAnimationFrame(() => add.current?.focus({ preventScroll: true }));
                }}><ArrowUpToLine size={15}/></button>
              <button type="button" className="icon-button" aria-label={`${t('移除源文件夹', 'Remove source folder')}: ${path}`}
                data-tooltip={t('移除源文件夹', 'Remove source folder')} disabled={Boolean(phase)} onClick={() => {
                  setFolders({ primary: paths[0]!, additional: paths.slice(1).filter(value => value !== path) });
                  setError('');
                  requestAnimationFrame(() => add.current?.focus({ preventScroll: true }));
                }}><X size={15}/></button>
            </div>}
          </li>;
        })}
      </ul>}
    </section>
    <p className="project-sources-note muted" id={note}>{t(
      '更换主目录只影响新会话的工作目录。项目内的本地会话共用源文件夹，下次发送时生效，审批权限不变。',
      'Changing the primary folder only affects the working directory of new conversations. Local conversations in this project share these folders from the next send, with the same tool approvals.')}</p>
    {paths.length >= MAX_PROJECT_SOURCE_FOLDERS && <p className="muted">{t(
      `最多 ${MAX_PROJECT_SOURCE_FOLDERS} 个源文件夹。`, `Up to ${MAX_PROJECT_SOURCE_FOLDERS} source folders.`)}</p>}
    {error && <p className="quit-error" role="alert">{error}</p>}
    <footer>
      <button type="button" ref={cancel} disabled={phase === 'save' || phase === 'pick'} onClick={onClose}>{t('取消', 'Cancel')}</button>
      {!original && phase !== 'load' ? <button type="button" onClick={() => setLoadAttempt(value => value + 1)}>{t('重试', 'Retry')}</button>
        : <button type="button" className="quit-confirm" disabled={Boolean(phase) || !changed} onClick={() => void save()}>
          <Save size={15}/>{phase === 'save' ? t('正在保存…', 'Saving...') : t('保存', 'Save')}
        </button>}
    </footer>
  </dialog>;
}
