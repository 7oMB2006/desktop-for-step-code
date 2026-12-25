import { FileText, X } from 'lucide-react';
import type { ComposerAttachment, DesktopBridge } from './contracts';
import type { OpenConversationImage } from './ConversationMedia';
import type { ComposerOwner } from './window-conversation';
import { IconButton } from './IconButton';
import { PastedTextAttachment } from './PastedTextAttachment';
import { imageBatchTooLarge, MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from './attachment-limits';

type Item = ComposerAttachment | { kind: 'remote'; name: string; path: string };
type Language = 'zh' | 'en';

export async function importComposerFiles(bridge: Pick<DesktopBridge, 'importFile' | 'importClipboardImage'>, files: File[], count: number, language: Language) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  if (files.length + count > MAX_ATTACHMENTS) throw new Error(t('最多添加 10 个附件', 'Maximum 10 attachments'));
  const added: ComposerAttachment[] = [];
  for (const file of files) {
    if (file.size > 50 * 1024 * 1024) throw new Error(t('文件不能超过 50 MiB', 'File exceeds 50 MiB'));
    try { added.push(await bridge.importFile(file)); }
    catch (error) {
      if (!file.type.startsWith('image/') || !String(error).includes('no local path')) throw error;
      if (file.size > MAX_IMAGE_BYTES) throw new Error(t('图片不能超过 10 MiB', 'Image exceeds 10 MiB'));
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      added.push(await bridge.importClipboardImage(btoa(binary), file.type, file.name || 'clipboard.png'));
    }
    if (imageBatchTooLarge(added.flatMap(item => item.kind === 'image' ? [item.content] : [])))
      throw new Error(t('图片合计不能超过 20 MiB', 'Total image size exceeds 20 MiB'));
  }
  return added;
}

export function ComposerAttachments<T extends Item>({ items, language, owner, openImage, onRemove, savingId, destination, disabled }: {
  items: T[]; language: Language; owner?: ComposerOwner; openImage: OpenConversationImage;
  onRemove: (item: T, index: number) => void; savingId?: string; destination?: string; disabled?: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  if (!items.length) return null;
  return <div className="attachments" aria-label={t('待发送附件', 'Pending attachments')}>{items.map((item, i) =>
    <div className={`attachment-card ${item.kind === 'remote' ? 'file' : item.kind}`} key={item.kind === 'file' ? item.id : `${item.name}-${i}`}
      title={item.kind === 'remote' ? item.path : destination ? t(`发送时上传至 ${destination}`, `Upload to ${destination} on send`) : undefined}>
      {item.kind === 'image' ? <button type="button" className="attachment-open" aria-label={t(`预览 ${item.name}`, `Preview ${item.name}`)}
        onClick={e => openImage(`data:${item.content.mimeType};base64,${item.content.data}`, item.name, e.currentTarget)}>
        <img src={`data:${item.content.mimeType};base64,${item.content.data}`} alt={item.name}/></button>
        : item.kind === 'file' && item.source === 'paste' ? <PastedTextAttachment id={item.id} owner={owner} language={language} size={item.size}/>
        : <div className="attachment-file"><FileText size={27}/><span>{item.name}</span><small>{item.kind === 'remote'
          ? t('远端文件引用', 'Remote file reference') : destination ? t('发送时上传', 'Upload on send') : t('本地文件引用', 'Local file reference')}</small></div>}
      <IconButton title={t('移除附件', 'Remove attachment')} tooltip={false} className="attachment-remove"
        disabled={disabled || item.kind === 'file' && savingId === item.id} onClick={() => onRemove(item, i)}><X size={13}/></IconButton>
    </div>)}</div>;
}
