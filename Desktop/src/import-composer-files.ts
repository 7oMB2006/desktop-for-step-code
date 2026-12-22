import type { ComposerAttachment, DesktopBridge } from './contracts';
import { imageBatchTooLarge, MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from './attachment-limits';

export async function importComposerFiles(bridge: DesktopBridge, files: File[], count: number, language: 'zh' | 'en') {
  const zh = language === 'zh';
  if (files.length + count > MAX_ATTACHMENTS) throw new Error(zh ? '最多添加 10 个附件' : 'Maximum 10 attachments');
  const added: ComposerAttachment[] = [];
  for (const file of files) {
    if (file.size > 50 * 1024 * 1024) throw new Error(zh ? '文件不能超过 50 MiB' : 'File exceeds 50 MiB');
    try {
      added.push(await bridge.importFile(file));
    } catch (error) {
      if (!file.type.startsWith('image/') || !String(error).includes('no local path')) throw error;
      if (file.size > MAX_IMAGE_BYTES) throw new Error(zh ? '图片不能超过 10 MiB' : 'Image exceeds 10 MiB');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      added.push(await bridge.importClipboardImage(btoa(binary), file.type, file.name || 'clipboard.png'));
    }
    if (imageBatchTooLarge(added.flatMap(item => item.kind === 'image' ? [item.content] : [])))
      throw new Error(zh ? '图片合计不能超过 20 MiB' : 'Total image size exceeds 20 MiB');
  }
  return added;
}
