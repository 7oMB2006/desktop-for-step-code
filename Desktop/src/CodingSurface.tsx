import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { BookOpenText, FileText, X } from 'lucide-react';
import type { ComposerAttachment } from './contracts';
import { moduleName, type InstructionStatus, type InstructionTarget } from './instruction-modules';

export function CodingViewport(props: ComponentProps<'div'>) {
  return <div className="conversation-shell" {...props}/>;
}

export function CodingComposer({ className = '', ...props }: ComponentProps<'div'>) {
  return <div className={`composer ${className}`} {...props}/>;
}

export function CodingAttachments({ items, zh, remove, disabled, paste, preview }: {
  items: ComposerAttachment[]; zh: boolean; remove(item: ComposerAttachment, i: number): void;
  disabled(item: ComposerAttachment): boolean;
  paste?(file: Extract<ComposerAttachment, { kind: 'file' }>): ReactNode;
  preview?(url: string, name: string, button: HTMLButtonElement): void;
}) {
  if (!items.length) return null;
  const label = zh ? '移除附件' : 'Remove attachment';
  return <div className="attachments" aria-label={zh ? '待发送附件' : 'Pending attachments'}>{items.map((item, i) => {
    const url = item.kind === 'image' ? `data:${item.content.mimeType};base64,${item.content.data}` : '';
    return <div className={`attachment-card ${item.kind}`} key={item.kind === 'file' ? item.id : `${item.name}-${i}`}>
      {item.kind === 'image' ? preview ? <button type="button" className="attachment-open"
        aria-label={zh ? `预览 ${item.name}` : `Preview ${item.name}`} onClick={e => preview(url, item.name, e.currentTarget)}>
        <img src={url} alt={item.name}/></button> : <img src={url} alt={item.name}/>
        : item.source === 'paste' && paste ? paste(item)
        : <div className="attachment-file"><FileText size={27}/><span>{item.name}</span><small>{zh ? '本地文件引用' : 'Local file reference'}</small></div>}
      <button type="button" className="icon-button attachment-remove" aria-label={label} disabled={disabled(item)}
        onClick={() => remove(item, i)}><X size={13}/></button>
    </div>;
  })}</div>;
}

export function SessionInstructions({ target, zh }: { target: InstructionTarget; zh: boolean }) {
  const [open, show] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  const [status, set] = useState<InstructionStatus>();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const load = async (ids?: string[] | null) => {
    wait(true); fail(false);
    try { set(await window.desktop!.sessionInstructions(target, ids !== undefined && status ? { ids, revision: status.revision } : undefined)); }
    catch { fail(true); }
    finally { wait(false); }
  };
  const label = zh ? '会话指令' : 'Session instructions';
  return <>
    <button type="button" className="icon-button" aria-label={label} data-tooltip={label} aria-expanded={open}
      onClick={() => { if (!open) void load(); show(!open); }}><BookOpenText size={16}/></button>
    {open && <dialog ref={dialog} aria-label={label} className="small-dialog instruction-dialog" onClose={() => show(false)}
      onKeyDown={e => e.stopPropagation()}>
        <header><strong>{label}</strong><button autoFocus className="icon-button" aria-label={zh ? '关闭' : 'Close'}
          onClick={() => dialog.current?.close()}><X size={16}/></button></header>
        {failed ? <p role="alert">{zh ? '指令读取或保存失败，请重新打开。' : 'Could not load or save. Reopen to refresh.'}</p>
          : status ? <>
            <p>{zh ? '当前运行实例：' : 'Current runtime: '}{status.loaded
              ? status.loaded.map(n => moduleName(n, zh)).join(' / ') || (zh ? '无附加模块' : 'No modules')
              : zh ? '未连接' : 'Not connected'}</p>
            <p className="muted">{zh ? '下次启动本机会话时加载的自定义模块' : 'Custom modules for the next local runtime'}</p>
            {!status.choices.length && <p>{zh ? '暂无自定义模块' : 'No custom modules'}</p>}
            {status.choices.map(m => <label className="checkbox" key={m.id}><input type="checkbox" disabled={busy}
              checked={m.selected} onChange={() => void load(status.choices.filter(c => c.id === m.id ? !c.selected : c.selected).map(c => c.id))}/>
              {m.name}</label>)}
            {!status.automatic && <button disabled={busy} onClick={() => void load(null)}>{zh ? '恢复自动继承' : 'Restore defaults'}</button>}
          </> : <p role="status">{zh ? '加载中…' : 'Loading…'}</p>}
    </dialog>}
  </>;
}
