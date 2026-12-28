import type { ComponentProps, ReactNode } from 'react';
import { FileText, X } from 'lucide-react';
import type { ComposerAttachment } from './contracts';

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
