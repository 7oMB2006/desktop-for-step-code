export const MAX_ATTACHMENTS = 10;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BATCH_BYTES = 20 * 1024 * 1024;
export const MAX_PASTED_TEXT_BYTES = 1024 * 1024;
export const MAX_CLIPBOARD_TEXT_LENGTH = 2_000_000;

export function imageBatchTooLarge(images: readonly { data?: string }[]) {
  let bytes = 0;
  for (const image of images) {
    const data = image.data ?? '';
    bytes += Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
    if (bytes > MAX_IMAGE_BATCH_BYTES) return true;
  }
  return false;
}
