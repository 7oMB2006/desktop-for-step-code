import { parseBlob } from 'music-metadata';

// Only inspect the beginning of the chosen file. Never resolve linked artwork.
export async function readAudioCover(file: Blob) {
  const limit = 4 * 1024 * 1024;
  const metadata = await parseBlob(file.slice(0, limit, file.type), {
    skipPostHeaders: true, maxMemoryAllocation: limit, maxMetadataEntries: 1024,
    maxWarnings: 16, signal: AbortSignal.timeout(1500),
  });
  const pictures = metadata.common.picture;
  // A tagged publisher logo, artist photo or back cover isn't the front cover.
  const picture = pictures?.find(item => /^(front|cover|cover \(front\))$/i.test(item.type ?? ''))
    ?? pictures?.find(item => !item.type || item.type.toLowerCase() === 'other');
  if (picture && picture.data.length <= 2 * 1024 * 1024) return picture;
}
