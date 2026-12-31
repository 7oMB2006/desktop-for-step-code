import type { Content, SessionImageSelection } from '../src/contracts';
import type { WorkerTransport } from './session-runtimes';

export function selectedImage(content: unknown, selection: SessionImageSelection): Content | undefined {
  if (!selection || typeof selection.id !== 'string' || !selection.id || selection.id.length > 200
    || !Number.isSafeInteger(selection.index) || selection.index < 0 || !Array.isArray(content)) return;
  const block = content[selection.index];
  if (block?.type === 'image' && block.desktopImage?.id === selection.id
    && block.desktopImage.index === selection.index && !block.data) return block;
}

export async function readSessionImage(rpc: Pick<WorkerTransport, 'request'>, block: Content) {
  const selection = block.desktopImage;
  if (!selection || block.data) return block;
  const { id, index } = selection;
  const { entries } = await rpc.request('get_entries', { desktopImage: { id, index } });
  const entry = entries?.length === 1 && entries[0];
  const content = entry?.type === 'message' ? entry.message?.content : entry?.type === 'custom_message' ? entry.content : undefined;
  const image = Array.isArray(content) && content[index];
  if (entry?.id !== id || image?.type !== 'image' || image.mimeType !== block.mimeType
    || !/^image\/(png|jpeg|webp|gif)$/.test(image.mimeType) || typeof image.data !== 'string'
    || !image.data.length || image.data.length > 16 * 1024 * 1024) throw new Error('Session image is unavailable');
  return { type: 'image', mimeType: image.mimeType as string, data: image.data as string };
}
