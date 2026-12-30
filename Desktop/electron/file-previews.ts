import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { realpath, stat, open } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { artifactFile } from './artifact-files';
import { imageMime } from './attachment-utils';
import { rasterPreviewWithinBudget } from './raster-preview-budget';
import { readDocx } from './docx-preview';
import { mediaResponse } from './media-response';
import { sensitiveDiffPath } from '../src/review-source';
import { MAX_FILE_PREVIEW_TABS } from '../src/file-preview-interaction';
import type { DroppedFilePreview, FilePreviewContent, FilePreviewDropIssue, FileTarget } from '../src/contracts';

const textTypes = new Map(Object.entries({
  '.md': 'markdown', '.markdown': 'markdown', '.txt': 'text', '.json': 'json', '.jsonl': 'json',
  '.js': 'javascript', '.jsx': 'javascript', '.ts': 'typescript', '.tsx': 'typescript',
  '.css': 'css', '.scss': 'scss', '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java',
  '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.xml': 'xml',
  '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'ini', '.ini': 'ini', '.sql': 'sql',
  '.sh': 'bash', '.ps1': 'powershell', '.log': 'text',
}));
const additionalTextTypes = new Map(Object.entries({
  '.mjs': 'javascript', '.cjs': 'javascript', '.mts': 'typescript', '.cts': 'typescript',
  '.jsonc': 'json', '.diff': 'diff', '.patch': 'diff',
}));
const imageTypes = new Map(Object.entries({
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
}));
const browserTypes = new Set(['.html', '.htm']);
const tableTypes = new Map<string, 'CSV' | 'TSV'>([['.csv', 'CSV'], ['.tsv', 'TSV']]);
const mediaTypes = new Map(Object.entries({
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
}));
export const inlineFileExtensions = [...browserTypes, '.pdf', '.docx', ...mediaTypes.keys(), ...tableTypes.keys(), ...imageTypes.keys(), ...textTypes.keys(), ...additionalTextTypes.keys()]
  .map(ext => ext.slice(1));
const externalTypes = new Set(['.html', '.htm', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.pdf', ...tableTypes.keys(), '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.wav', '.mp3', '.ogg', '.flac',
  '.mp4', '.webm', '.mov', ...[...textTypes.keys()].filter(ext => !['.sh', '.ps1', '.js', '.py'].includes(ext))]);
export function fileMode(path: string): FilePreviewContent['mode'] | 'browser' | 'external' {
  const ext = extname(path).toLowerCase();
  if (browserTypes.has(ext)) return 'browser';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (tableTypes.has(ext)) return 'table';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  if (imageTypes.has(ext)) return 'image';
  const media = mediaTypes.get(ext);
  if (media) return media.startsWith('audio/') ? 'audio' : 'video';
  return textTypes.has(ext) || additionalTextTypes.has(ext) ? 'text' : 'external';
}
export function canOpenExternally(path: string) { return externalTypes.has(extname(path).toLowerCase()); }
async function audioCover(path: string) {
  const { readAudioCover } = await import('../src/audio-cover');
  const picture = await readAudioCover(await openAsBlob(path, { type: mediaTypes.get(extname(path).toLowerCase()) }));
  if (!picture) return;
  const bytes = Buffer.from(picture.data);
  const mime = imageMime(bytes);
  if (mime && rasterPreviewWithinBudget(bytes, mime)) return `data:${mime};base64,${bytes.toString('base64')}`;
}

function decodePreviewText(bytes: Buffer) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('This encoding is not supported by the text preview'); }
  if (text.includes('\0')) throw new Error('Binary files are not available for text preview');
  return text;
}

export async function readPreview(path: string, expected?: Pick<import('node:fs').BigIntStats, 'dev' | 'ino'>): Promise<FilePreviewContent> {
  if (sensitiveDiffPath(path)) throw new Error('Sensitive files are not available for inline preview');
  const mode = fileMode(path);
  if (mode === 'browser' || mode === 'external') throw new Error('This file type has no inline preview');
  if (mode === 'audio' || mode === 'video') {
    if (expected) throw new Error('Media playback requires a local preview grant');
    const info = await stat(path);
    if (!info.isFile()) throw new Error('Not a regular file');
    const cover = mode === 'audio' ? await audioCover(path).catch(() => undefined) : undefined;
    return { path, name: basename(path), size: info.size, mode, format: extname(path).slice(1).toUpperCase(), revision: randomUUID(), cover };
  }
  const ext = extname(path).toLowerCase();
  const raster = mode === 'image' && ext !== '.svg';
  const limitMiB = mode === 'pdf' ? 25 : mode === 'docx' ? 16 : raster ? 10 : 1;
  const handle = await open(path, 'r');
  try {
    if (expected) {
      const opened = await handle.stat({ bigint: true });
      if (opened.dev !== expected.dev || opened.ino !== expected.ino || opened.nlink !== 1n) throw new Error('File changed');
    }
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Not a regular file');
    if (info.size > limitMiB * 1024 * 1024) {
      if (mode === 'docx') return { path, name: basename(path), size: info.size, mode, reason: 'size' };
      const kind = mode === 'pdf' ? 'PDF' : raster ? 'Image' : 'Text, table and SVG';
      throw new Error(`${kind} preview is limited to ${limitMiB} MiB`);
    }
    const buffer = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== info.size) throw new Error('File changed; refresh the preview');
    const bytes = buffer.subarray(0, count);
    const identity = { path, name: basename(path), size: count };
    if (mode === 'pdf') {
      if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('File contents do not match the PDF format');
      return { ...identity, mode, bytes: new Uint8Array(bytes) };
    }
    if (mode === 'docx') {
      try { return { ...identity, mode, document: await readDocx(bytes) }; }
      catch { return { ...identity, mode, reason: 'document' }; }
    }
    if (mode === 'image') {
      const mime = imageTypes.get(ext)!;
      // SVG bytes go only to an image element; never load them as a document.
      if (raster) {
        const gif = ['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6));
        if ((gif ? 'image/gif' : imageMime(bytes)) !== mime) throw new Error('File contents do not match the image format');
        if (!rasterPreviewWithinBudget(bytes, mime)) throw new Error('Inline image preview requires a valid static image within the size limit');
      }
      const image = `data:${mime};base64,${bytes.toString('base64')}`;
      if (ext === '.svg') return { ...identity, mode, image, format: 'SVG', text: decodePreviewText(bytes), language: 'xml' };
      return { ...identity, mode, image, format: mime.slice('image/'.length).toUpperCase() };
    }
    if (mode === 'table') return { ...identity, mode, format: tableTypes.get(ext)!, text: decodePreviewText(bytes) };
    return { ...identity, mode, text: decodePreviewText(bytes), language: textTypes.get(ext) ?? additionalTextTypes.get(ext) };
  } finally { await handle.close(); }
}

export class FilePreviews {
  private grants = new Map<string, { path: string; cwd?: string; reference?: string }>();
  private drops = new Map<string, DroppedFilePreview>();
  private dropOwner?: string;
  constructor(private workspace: (runtimeId: string) => string) {}
  async media(request: Request, owner?: string) {
    const match = /^dfsc-media:\/\/preview\/([a-f0-9-]{36})$/.exec(request.url);
    if (!match) return new Response(null, { status: 404 });
    const target = { grantId: match[1] };
    try {
      const { path } = await this.resolve(target, owner);
      const mime = mediaTypes.get(extname(path).toLowerCase());
      if (!mime || sensitiveDiffPath(path)) throw new Error('Invalid media target');
      const handle = await open(path, 'r');
      let streaming = false;
      try {
        const info = await handle.stat();
        if (!info.isFile() || (await this.resolve(target, owner)).path !== path) throw new Error('File changed');
        return await mediaResponse(request, mime, info.size, async (start, end) => {
          const stream = handle.createReadStream({ start, end, signal: request.signal });
          streaming = true;
          return stream;
        });
      } finally { if (!streaming) await handle.close(); }
    } catch { return new Response(null, { status: 404 }); }
  }
  selectDropOwner(owner?: string) {
    if (owner === this.dropOwner) return;
    this.dropOwner = owner;
    this.drops.clear();
  }
  releaseDrops(ids: string[]) {
    for (const id of ids) this.drops.delete(id);
  }
  async acceptDrop(path: string, owner: string, current: () => boolean): Promise<DroppedFilePreview | FilePreviewDropIssue> {
    const name = basename(path);
    // Windows UNC and device paths are not local drive file selections.
    const localPath = (value: string) => isAbsolute(value) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value));
    if (!localPath(path)) return { name, reason: 'native' };
    let canonical: string;
    try {
      canonical = await realpath(path);
      if (!localPath(canonical)) return { name, reason: 'native' };
      if (!(await stat(canonical)).isFile()) return { name, reason: 'regular' };
    } catch { return { name, reason: 'unreadable' }; }
    if (sensitiveDiffPath(path) || sensitiveDiffPath(canonical)) return { name, reason: 'sensitive' };
    const mode = fileMode(canonical);
    if (mode === 'browser' || mode === 'external') return { name, reason: 'unsupported' };
    if (!current() || this.dropOwner !== owner) return { name, reason: 'context' };
    const already = [...this.drops.values()].find(file => file.path === canonical);
    if (already) return already;
    try {
      const file = await readPreview(canonical);
      if (file.mode === 'docx' && !file.document) return { name, reason: 'unreadable' };
    }
    catch { return { name, reason: 'unreadable' }; }
    if (!current() || this.dropOwner !== owner) return { name, reason: 'context' };
    const existing = [...this.drops.values()].find(file => file.path === canonical);
    if (existing) return existing;
    // Allow room for one incoming batch before the renderer reconciles its tab limit.
    if (this.drops.size >= MAX_FILE_PREVIEW_TABS * 2) return { name, reason: 'too-many' };
    const file = { id: randomUUID(), path: canonical, name: basename(canonical) };
    this.drops.set(file.id, file);
    return file;
  }
  async grant(path: string, scope?: { cwd: string; reference: string }) {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isFile()) throw new Error('Not a regular file');
    const existing = [...this.grants].find(([, value]) => value.path === canonical && value.cwd === scope?.cwd);
    if (existing) return { id: existing[0], path: canonical };
    if (this.grants.size >= 64) throw new Error('File preview limit reached; restart the app to open more files');
    const id = randomUUID();
    this.grants.set(id, { path: canonical, ...scope });
    return { id, path: canonical };
  }
  async resolve(target: FileTarget, dropOwner?: string): Promise<{ id: string; path: string; dropped?: true }> {
    if (!target || typeof target !== 'object') throw new Error('Invalid file target');
    if ('pastedTextId' in target) throw new Error('Pasted text only supports the attachment preview');
    if ('grantId' in target) {
      const dropped = dropOwner !== undefined && dropOwner === this.dropOwner && this.drops.get(target.grantId);
      if (dropped) {
        if (await realpath(dropped.path) !== dropped.path || !(await stat(dropped.path)).isFile())
          throw new Error('Selected file target changed');
        if (dropOwner !== this.dropOwner || this.drops.get(dropped.id) !== dropped) throw new Error('Unknown file permission');
        return { id: dropped.id, path: dropped.path, dropped: true };
      }
      const grant = typeof target.grantId === 'string' && this.grants.get(target.grantId);
      if (!grant) throw new Error('Unknown file permission');
      if (grant.cwd && grant.reference) {
        const file = await artifactFile(grant.cwd, grant.reference);
        if (!file.exists || file.path !== grant.path) throw new Error('File changed or is no longer available');
      } else if (await realpath(grant.path) !== grant.path) throw new Error('Selected file target changed');
      if (!(await stat(grant.path)).isFile()) throw new Error('Not a regular file');
      return { id: target.grantId, path: grant.path };
    }
    if (typeof target.runtimeId !== 'string' || typeof target.path !== 'string') throw new Error('Invalid file target');
    const cwd = this.workspace(target.runtimeId);
    const file = await artifactFile(cwd, target.path);
    if (!file.exists) throw new Error('File no longer exists');
    return this.grant(file.path, { cwd, reference: target.path });
  }
}
