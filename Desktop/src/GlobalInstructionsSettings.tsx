import React, { useEffect, useState } from 'react';
import { Check, Copy, Plus, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { moduleName, profiles, type InstructionDocument, type InstructionModule } from './instruction-modules';
import type { DesktopBridge } from './contracts';
import { MAX_GLOBAL_INSTRUCTIONS_LENGTH, type GlobalInstructions } from './global-instructions';
import './global-instructions.css';

export function useGlobalInstructionsEditor(bridge: DesktopBridge | undefined, active: boolean) {
  const [document, setDocument] = useState<InstructionDocument>();
  const [approved, setApproved] = useState<{ id: string; name: string }[]>([]);
  const [selected, select] = useState('personal');
  const [module, edit] = useState<InstructionModule>();
  const original = document?.modules.find(m => m.id === selected);
  const choose = (id: string, doc = document) => {
    select(id); edit(doc?.modules.find(m => m.id === id)); setSaved(false); setError(undefined);
  };
  const loadModules = async () => {
    const doc = await bridge?.instructionModules?.();
    setDocument(doc);
    if (doc) choose(doc.modules.some(m => m.id === selected) ? selected : 'personal', doc);
  };
  const [value, setValue] = useState<GlobalInstructions>();
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  const [error, setError] = useState<'load' | 'save' | 'conflict'>();
  useEffect(() => { setCopyStatus(undefined); }, [value?.path]);
  useEffect(() => {
    if (!active || !bridge) return;
    let live = true;
    if (!document || module === original && !busy) void bridge.instructionModules?.().then(doc => {
      if (!live) return;
      setDocument(doc);
      if (module) edit(current => current === module ? doc.modules.find(m => m.id === selected) : current);
      if (module && !doc.modules.some(m => m.id === selected)) select('personal');
    }, () => { if (live) setError('load'); });
    void bridge.workerState?.().then(state => {
      if (live) setApproved(state.clients.flatMap(c => c.proposals.filter(p => p.state === 'approved')
        .map(p => ({ id: p.id, name: `${c.name} / ${p.name}` }))));
    }, () => { if (live) setApproved([]); });
    return () => { live = false; };
  }, [active, bridge]);
  useEffect(() => {
    if (copyStatus !== 'copied') return;
    const timer = setTimeout(() => setCopyStatus(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copyStatus]);
  useEffect(() => {
    if (!bridge || !active || value) return;
    let live = true;
    setLoading(true);
    setError(undefined);
    void bridge.globalInstructions().then(next => {
      if (live) { setValue(next); setDraft(next.content); setLoading(false); }
    }, () => { if (live) { setError('load'); setLoading(false); } });
    return () => { live = false; };
  }, [bridge, active, Boolean(value)]);

  const reload = async () => {
    if (!bridge) return;
    setLoading(true); setError(undefined); setSaved(false);
    try {
      const next = await bridge.globalInstructions();
      setValue(next); setDraft(next.content);
      await loadModules();
    } catch { setError('load'); }
    finally { setLoading(false); }
  };
  const update = (patch: Partial<InstructionModule>) => {
    if (module) edit({ ...module, ...patch });
    setSaved(false);
  };
  const change = (content: string) => { if (module) update({ content }); else setDraft(content); setSaved(false); };
  const save = async (remove = false) => {
    if (!bridge || !value) return;
    setBusy(true); setSaved(false); setError(undefined);
    try {
      if (module && document) {
        const list = original ? document.modules.map(m => m.id === selected ? module : m) : [...document.modules, module];
        const doc = await bridge.saveInstructionModules(remove ? list.filter(m => m.id !== selected) : list, document.revision);
        setDocument(doc); choose(remove ? 'personal' : selected, doc); setSaved(!remove);
        return;
      }
      const next = await bridge.saveGlobalInstructions(draft, value.revision);
      setValue(next); setDraft(next.content); setSaved(true);
    } catch (error) {
      setError(String(error).includes('GLOBAL_INSTRUCTIONS_CONFLICT') ? 'conflict' : 'save');
    } finally { setBusy(false); }
  };
  const dirty = module ? JSON.stringify(module) !== JSON.stringify(original) : Boolean(value && draft !== value.content);
  const limit = module && document ? 12000 - document.modules.reduce((n, m) => n + (m.id === selected ? 0 : m.content.length), 0)
    : MAX_GLOBAL_INSTRUCTIONS_LENGTH;
  const tooLong = (module?.content ?? draft).length > limit;
  const discard = () => { if (module) choose(original ? selected : 'personal'); else if (value) change(value.content); setError(undefined); };
  const add = () => {
    const id = crypto.randomUUID();
    choose(id); edit({ id, name: '', content: '', automatic: false, workers: null });
  };
  const copyPath = async () => {
    if (!bridge || !value) return;
    try { await bridge.copyText(value.path); setCopyStatus('copied'); }
    catch { setCopyStatus('failed'); }
  };
  return { value, draft: module?.content ?? draft, loading, busy, saved, copyStatus, error, dirty, tooLong, reload, change, save, discard, copyPath,
    module, selected, choose, document, add, update, limit, original, approved };
}

export function GlobalInstructionsSettings({ editor, language }: { editor: ReturnType<typeof useGlobalInstructionsEditor>; language: string }) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const { value, draft, loading, busy, saved, copyStatus, error, dirty, tooLong, reload, change, save, discard, copyPath } = editor;
  const { module, selected, choose, document, update, limit } = editor;
  const custom = module && !['common', 'worker'].includes(selected);
  const [deleting, confirmDelete] = useState(false);
  useEffect(() => confirmDelete(false), [selected]);
  return <section className="global-instructions" aria-labelledby="global-instructions-title">
    <div className="section-heading"><h3 id="global-instructions-title">{t('全局指令', 'Global instructions')}</h3>
      <button type="button" className="icon-button" disabled={busy || loading}
        aria-label={t('重新加载已保存指令', 'Reload saved instructions')} data-tooltip={t('重新加载已保存指令', 'Reload saved instructions')}
        onClick={() => void reload()}><RotateCcw size={16}/></button>
    </div>
    {document && <div className="instruction-picker">
      <DisclosureSelect aria-label={t('指令模块', 'Instruction module')} value={selected} disabled={busy || loading || dirty}
        onChange={e => choose(e.target.value)}>
        <option value="personal">{moduleName('personal', language === 'zh')}</option>
        {document.modules.map(m => <option key={m.id} value={m.id}>{moduleName(m.name, language === 'zh')}</option>)}
        {custom && !editor.original && <option value={selected}>{t('新模块', 'New module')}</option>}
      </DisclosureSelect>
      <button className="icon-button" disabled={busy || loading || dirty || document.modules.length >= 34}
        aria-label={t('新增模块', 'Add module')} data-tooltip={t('新增模块', 'Add module')} onClick={editor.add}><Plus size={16}/></button>
    </div>}
    {custom && <fieldset className="instruction-custom" disabled={busy || loading}>
      <input aria-label={t('模块名称', 'Module name')} placeholder={t('模块名称', 'Module name')} maxLength={48}
        value={module.name} onChange={e => update({ name: e.target.value })}/>
      <label className="checkbox"><input type="checkbox" checked={module.automatic} onChange={e => update({ automatic: e.target.checked })}/>
        {t('本机编程自动加载', 'Load automatically in local coding')}</label>
      <label className="checkbox"><input type="checkbox" checked={!!module.workers} onChange={e => update({ workers: e.target.checked ? [] : null })}/>
        {t('共享给指定百工预设', 'Share with selected Worker profiles')}</label>
      {module.workers && [...profiles.map(id => ({ id, name: id })), ...editor.approved].map(({ id, name }) =>
        <label key={id} className="checkbox"><input type="checkbox" checked={module.workers!.includes(id)}
          onChange={e => update({ workers: e.target.checked ? [...module.workers!, id] : module.workers!.filter(key => key !== id) })}/><bdi>{name}</bdi></label>)}
    </fieldset>}
    <dl className="instructions-scope">
      <div><dt>{t('范围', 'Scope')}</dt><dd>{!module ? t('普通会话和本机接管，不共享给外部 Worker', 'Regular chats and local takeover only')
        : selected === 'common' ? t('本机和所有百工 Worker，包括外部委派', 'Local coding and all Workers, including external tasks')
        : selected === 'worker' ? t('所有百工 Worker，不用于原生接管', 'All Workers, excluding local coding')
        : module.workers?.length ? t('本机可选，已授权的预设自动加载', 'Optional locally, automatic for selected profiles')
        : t('普通会话和本机接管，不用于受限 Worker', 'Regular chats and local takeover, excluding restricted Workers')}</dd></div>
      {(!module || custom) && <div><dt>{t('注意', 'Note')}</dt><dd>{t('已开放远程控制的普通会话仍使用该会话的指令。', 'Remote control of a regular chat keeps its session instructions.')}</dd></div>}
      {!!module?.workers?.length && <div><dt>{t('共享', 'Shared')}</dt><dd>{t('内容可能出现在对外回复中，请勿填写凭据或私人信息。', 'Replies may reveal these instructions. Exclude credentials and private details.')}</dd></div>}
      <div><dt>{t('生效', 'Applies')}</dt><dd>{t('保存后，新建会话或手动重启会话运行时生效；已启动的会话不会自动更新', 'After saving, start a new conversation or manually restart its runtime. Already-started conversations do not update automatically.')}</dd></div>
      {value && !module && <div><dt>{t('文件', 'File')}</dt><dd>
        <div className="instructions-path"><code>{value.path}</code>
          <button type="button" className="icon-button" aria-label={t('复制指令文件路径', 'Copy instructions file path')}
            data-tooltip={t('复制指令文件路径', 'Copy instructions file path')} onClick={() => void copyPath()}>
            {copyStatus === 'copied' ? <Check size={14}/> : <Copy size={14}/>}
          </button>
        </div>
        {copyStatus === 'failed' && <span className="instructions-error" role="alert">{t('路径复制失败，请重试。', 'Could not copy the path. Try again.')}</span>}
      </dd></div>}
    </dl>
    {!value ? <p className="muted" role="status">{loading ? t('加载中…', 'Loading…') : t('无法读取全局指令。', 'Could not load global instructions.')}</p> : <>
      <label className="instructions-editor">{t('自定义指令', 'Custom instructions')}
        <textarea aria-label={t('全局指令内容', 'Global instructions content')} aria-describedby="instructions-count"
          aria-invalid={tooLong || undefined} spellCheck={false} disabled={busy || loading} value={draft}
          onChange={event => change(event.target.value)}/>
      </label>
      <div className={`instructions-meta${tooLong ? ' invalid' : ''}`}>
        <span role="status">{tooLong ? t('内容超出长度限制', 'Content exceeds the length limit') : dirty ? t('未保存', 'Unsaved changes') : saved ? <><Check size={14}/>{t('已保存到文件', 'Saved to file')}</> : (module ? document?.revision : value.revision) === 'missing' ? t('尚未创建指令文件', 'Instructions file not created yet') : t('已读取本地文件', 'Loaded from local file')}</span>
        <span id="instructions-count">{draft.length.toLocaleString()} / {limit.toLocaleString()}</span>
      </div>
      <div className="instructions-actions">
        <button type="button" className="primary" disabled={busy || loading || !dirty || tooLong || Boolean(custom && !module.name.trim())} onClick={() => void save()}>
          <Save size={15}/>{busy ? t('保存中…', 'Saving…') : t('保存指令', 'Save instructions')}</button>
        <button type="button" className="icon-button" disabled={busy || loading || !dirty} aria-label={t('还原更改', 'Discard changes')}
          data-tooltip={t('还原更改', 'Discard changes')} onClick={discard}><Undo2 size={16}/></button>
        <button type="button" className="icon-button" disabled={busy || loading || !draft} aria-label={t('清空编辑内容', 'Clear editor')}
          data-tooltip={t('清空编辑内容', 'Clear editor')} onClick={() => change('')}><Trash2 size={16}/></button>
        {custom && editor.original && <button disabled={busy || loading} onClick={() => deleting ? void save(true) : confirmDelete(true)}>
          {deleting ? t('确认删除模块', 'Confirm removal') : t('删除模块', 'Remove module')}</button>}
        {deleting && <button onClick={() => confirmDelete(false)}>{t('取消', 'Cancel')}</button>}
      </div>
    </>}
    {error && <p className="instructions-error" role="alert">{error === 'conflict'
      ? t('本地指令已被其他操作修改。你的编辑仍保留；重新加载会替换当前编辑。', 'Local instructions changed elsewhere. Your edits are preserved; reloading replaces the editor.')
      : error === 'load' ? t('读取失败。请检查本地指令文件后重新加载。', 'Loading failed. Check the local instructions file and reload.')
      : t('保存失败，编辑内容仍保留。请检查本地配置文件是否可写。', 'Saving failed. Your edits are preserved. Check that the local configuration file is writable.')}</p>}
  </section>;
}
