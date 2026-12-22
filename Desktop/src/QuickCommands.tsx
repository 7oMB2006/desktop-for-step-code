import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { BookOpen, ClipboardList, Code2, Ellipsis, FileSearch, FlaskConical, Folder, GripVertical,
  MessageSquare, Pencil, Plus, Sparkles, Terminal, Trash2, X } from 'lucide-react';
import { IconButton } from './IconButton';
import { bindPriorityDrag, capturePriorityRows, settlePriorityRows } from './priority-order-motion';
import { composerInput } from './composer-input';
import type { DesktopBridge } from './contracts';
import { insertQuickText, localQuickItem, quickIcons, reorderQuickItems, type QuickList, type QuickItem } from './quick-commands';
import './quit-confirmation.css';
import './quick-commands.css';

const icons = { book: BookOpen, review: FileSearch, plan: ClipboardList, terminal: Terminal, skill: Sparkles,
  code: Code2, test: FlaskConical, message: MessageSquare };
const iconNames = { book: '书籍', review: '审查', plan: '计划', terminal: '终端', skill: '技能', code: '代码', test: '测试', message: '消息' };

export function useQuickCommands(bridge: DesktopBridge | undefined, project: string | undefined, scope: string,
  zh: boolean, disabled: boolean, draft: string, change: (next: string) => void, report: (message: string) => void) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [state, setState] = useState<{ key: string; list: QuickList }>();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<QuickItem>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const drag = useRef('');
  const dialog = useRef<HTMLDialogElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const positions = useRef<ReturnType<typeof capturePriorityRows> | null>(null);
  const key = JSON.stringify([scope, project]);
  const generation = useRef(0);
  const list = state?.key === key ? state.list : undefined;
  const enabled = !!bridge?.quickCommands && !!scope;
  useEffect(() => {
    setOpen(false); setEdit(undefined); setError(''); setSaving(false);
    const current = ++generation.current;
    if (!enabled) return;
    void bridge!.quickCommands(project).then(list => {
      if (current === generation.current) setState(Array.isArray(list?.items) ? { key, list } : undefined);
    }).catch(() => {
      if (current === generation.current) report(t('无法读取快捷指令。', 'Could not load quick commands.'));
    });
    return () => { generation.current++; };
  }, [key, enabled]);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, [open, key]);
  const busy = disabled || saving;
  useLayoutEffect(() => {
    const container = rows.current;
    if (container && positions.current) settlePriorityRows(container, positions.current);
    positions.current = null;
    if (!container || !enabled || !list || busy) return;
    return bindPriorityDrag(container, reorder);
  }, [list, enabled, busy, open, edit]);
  if (!list || !enabled) return {};
  const items = list.items;
  const save = async (next: QuickList) => {
    if (busy) return;
    const current = generation.current;
    setSaving(true); setError('');
    setState({ key, list: next });
    try {
      const saved = await bridge!.quickCommands(project, next);
      if (current === generation.current) { setState({ key, list: saved }); setEdit(undefined); }
    } catch {
      if (current === generation.current) {
        setState({ key, list });
        const message = t('未能保存快捷指令，请重试。', 'Could not save quick commands. Try again.');
        if (open) setError(message); else report(message);
      }
    } finally { if (current === generation.current) setSaving(false); }
  };
  const update = (items: QuickItem[]) => void save({ ...list, items });
  const remove = (id: string) => update(items.filter(item => item.id !== id));
  const reorder = (id: string, index: number, before?: ReturnType<typeof capturePriorityRows>) => {
    const next = reorderQuickItems(items, id, index);
    if (items === next || busy) return;
    positions.current = before ?? null;
    update(next);
  };
  const dragging = (id: string, index: number) => ({
    draggable: !busy,
    onDragStart(event: DragEvent) {
      drag.current = id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-dfsc-quick', id);
    },
    onDragEnd() { drag.current = ''; },
    onDragOver(event: DragEvent) { if (drag.current) event.preventDefault(); },
    onDrop(event: DragEvent) {
      if (!drag.current) return;
      event.preventDefault(); event.stopPropagation();
      reorder(drag.current, index); drag.current = '';
    },
  });
  const close = () => { setOpen(false); setEdit(undefined); setError(''); };
  const insert = (item: QuickItem) => {
    if (busy) return;
    const next = insertQuickText(draft, item.text);
    const input = composerInput(document.querySelector('main .composer') ?? document);
    close(); change(next);
    requestAnimationFrame(() => {
      if (!input?.isConnected || input.value !== next) return;
      input.focus(); input.setSelectionRange(next.length, next.length);
    });
  };
  const add = () => {
    setOpen(true);
    setEdit({ id: crypto.randomUUID(), name: '', text: '', icon: 'message', project: false });
  };
  const label = t('快捷指令', 'Quick commands');
  const addLabel = t('新增快捷指令', 'Add quick command');
  const global = t('全局', 'Global'), local = t('仅当前项目', 'This project');
  const favorites = {
    has: (keyword: string) => items.some(item => item.text === keyword),
    toggle(keyword: string, title: string) {
      const existing = items.find(item => item.text === keyword);
      if (existing) remove(existing.id);
      else update([...items, { id: crypto.randomUUID(), text: keyword, name: title.slice(0, 60),
        project: Boolean(project), icon: keyword.startsWith('/skill:') ? 'skill' : 'terminal' }]);
    },
  };
  const visibility = { visible: !list.hidden, disabled: busy,
    toggle: () => void save({ ...list, hidden: !list.hidden }) };
  const home = !list.hidden ? <>
    {items.slice(0, 4).map((raw, index) => {
      const item = localQuickItem(raw, zh), Icon = icons[item.icon];
      return <button type="button" key={item.id} {...dragging(item.id, index)} disabled={busy}
        title={item.text} onClick={() => insert(item)}><Icon size={15}/><span>{item.name}</span></button>;
    })}
    <IconButton title={t('查看全部快捷指令', 'View all quick commands')} disabled={busy}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><Ellipsis size={15}/></IconButton>
    <IconButton title={addLabel} disabled={busy} onClick={add}><Plus size={15}/></IconButton>
  </> : undefined;
  const panel = open && <dialog ref={dialog} className="quit-confirmation quick-dialog" aria-label={label}
    onKeyDown={event => event.stopPropagation()} onCancel={event => {
      event.preventDefault(); if (!saving) { if (edit) setEdit(undefined); else close(); }
    }}>
    <header><h2>{edit ? items.some(item => item.id === edit.id) ? t('编辑快捷指令', 'Edit quick command') : addLabel : label}</h2>
      <IconButton title={t('关闭', 'Close')} disabled={saving} onClick={close}><X size={17}/></IconButton></header>
    {edit ? <form onSubmit={event => {
      event.preventDefault();
      if (busy || !edit.name.trim() || !edit.text.trim()) return;
      const next = { ...edit, name: edit.name.trim(), preset: undefined };
      update(items.some(item => item.id === edit.id) ? items.map(item => item.id === edit.id ? next : item) : [...items, next]);
    }}>
      <label>{t('名称', 'Name')}<input autoFocus required disabled={saving} maxLength={60} value={edit.name}
        onChange={e => setEdit({ ...edit, name: e.target.value })}/></label>
      <div className="quick-icons">{quickIcons.map(icon => {
        const Icon = icons[icon], name = zh ? iconNames[icon] : icon;
        return <button type="button" key={icon} disabled={saving} title={name} aria-label={name} aria-pressed={edit.icon === icon}
          onClick={() => setEdit({ ...edit, icon })}><Icon size={16}/></button>;
      })}</div>
      <label>{t('提示词或指令', 'Prompt or command')}<textarea required disabled={saving} rows={5} maxLength={8192}
        value={edit.text} onChange={e => setEdit({ ...edit, text: e.target.value })}/></label>
      {project && <label className="checkbox" title={project}><input type="checkbox" role="switch" disabled={saving} checked={edit.project}
        onChange={e => setEdit({ ...edit, project: e.target.checked })}/>{local}</label>}
      <footer><button type="button" disabled={saving} onClick={() => { setEdit(undefined); setError(''); }}>{t('取消', 'Cancel')}</button>
        <button className="quit-confirm" disabled={busy || !edit.name.trim() || !edit.text.trim()}>{t('保存', 'Save')}</button></footer>
    </form> : <>
      <div className="quick-list" ref={rows}>
        {!items.length && <p className="muted">{t('暂无快捷指令', 'No quick commands yet')}</p>}
        {items.map((raw, index) => {
          const item = localQuickItem(raw, zh), Icon = icons[item.icon];
          return <div className="quick-row" key={item.id} data-order={item.id}>
            <button type="button" className="icon-button quick-grip" data-order-grip
              aria-label={t(`调整顺序：${item.name}`, `Reorder ${item.name}`)} aria-disabled={busy || items.length < 2}
              aria-keyshortcuts="ArrowUp ArrowDown" data-tooltip={t('拖动排序', 'Drag to reorder')}
              onKeyDown={event => {
                if (!rows.current || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault();
                reorder(item.id, index + (event.key === 'ArrowUp' ? -1 : 1), capturePriorityRows(rows.current));
              }}><GripVertical size={14}/></button>
            <button type="button" className="quick-use" disabled={busy} title={item.text} onClick={() => insert(item)}>
              <Icon size={16}/><span>{item.name}<small>{item.text}</small></span>
              {item.project && <Folder size={13} aria-label={local}/>}</button>
            <IconButton title={`${t('编辑', 'Edit')} · ${item.project ? local : global}`} disabled={busy} onClick={() => setEdit(item)}><Pencil size={14}/></IconButton>
            <IconButton title={t('移除', 'Remove')} disabled={busy} onClick={() => remove(item.id)}><Trash2 size={14}/></IconButton>
          </div>;
        })}
      </div>
      <footer><label className="checkbox"><input type="checkbox" role="switch" checked={visibility.visible} disabled={busy}
        onChange={visibility.toggle}/>{t('在首页显示', 'Show on home')}</label>
        <button className="quit-confirm" disabled={busy} onClick={add}><Plus size={14}/>{t('新增', 'Add')}</button></footer>
    </>}
    {error && <p className="quit-error" role="alert">{error}</p>}
  </dialog>;
  return { home, panel, favorites, visibility };
}
