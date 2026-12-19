import { createHash, createHmac, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { Nodes } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Content, Message } from '../src/contracts';
import { sensitiveDiffPath } from '../src/review-source';
import { localReference, turnArtifacts, turnOutputPaths } from '../src/turn-artifacts';
import { visibleInputBlocks } from '../src/ultracode-input';
import { isUserMessage } from '../src/user-message';
import { WEB_REMOTE_IMAGE_BYTES, WEB_REMOTE_IMAGES, WEB_REMOTE_OUTPUT_BYTES, type WebRemoteAsset,
  type WebRemoteImage, type WebRemoteOutput } from '../src/web-remote';
import { artifactFile } from './artifact-files';

type ImageMime = typeof WEB_REMOTE_IMAGES[number];
type EmbeddedSource = { kind: 'embedded'; mime: ImageMime; block: number; digest: string };
type Source = { kind: 'image' | 'output'; reference: string } | EmbeddedSource;
type FileSource = Exclude<Source, { kind: 'embedded' }>;
export type RegisterMedia = (source: Source, position: number) => WebRemoteAsset;
const imageTypes: Record<string, ImageMime> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};
const inlineChars = 4 * Math.ceil(WEB_REMOTE_IMAGE_BYTES / 3);
const parser = unified().use(remarkParse);
const maxTurnEntries = 160;

const filename = (reference: string) => Array.from(basename(reference.replace(/\\/g, '/'))
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>:"|?*]/gu, '_')).slice(-160).join('') || 'output';
const validReference = (path: string) => !/^[\\/]{2}/u.test(path)
  && !path.replace(/^[a-z]:[\\/]/iu, '').includes(':')
  && !path.split(/[\\/]/u).some(part => part.toLowerCase() === '.git' || sensitiveDiffPath(part));

export class TranscriptMedia {
  private secret = randomBytes(32);
  private entries = new Map<string, { session: string; position: number; source: Source }>();

  register(session: string): RegisterMedia {
    return (source, position) => {
      const id = createHmac('sha256', this.secret).update(JSON.stringify([session, position, source.kind,
        ...(source.kind === 'embedded' ? [source.block, source.digest] : [source.reference])])).digest('base64url');
      this.entries.delete(id);
      this.entries.set(id, { session, position, source });
      if (this.entries.size > 1024) this.entries.delete(this.entries.keys().next().value!);
      const name = source.kind === 'embedded' ? `image${Object.keys(imageTypes).find(ext => imageTypes[ext] === source.mime) ?? ''}`
        : filename(localReference(source.reference) ?? source.reference);
      return { id, name };
    };
  }

  find(session: string, id: string) {
    const entry = this.entries.get(id);
    if (entry?.session !== session) return;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry;
  }
}

const embedded = new WeakMap<Content, { data: string; mime: string; digest: string }>();
function messageImage(block: Content, index: number): EmbeddedSource | undefined {
  const { data, mimeType } = block;
  if (block.type !== 'image' || typeof data !== 'string' || !data.length || data.length > inlineChars
    || !WEB_REMOTE_IMAGES.includes(mimeType as ImageMime)) return;
  const mime = mimeType as ImageMime;
  const previous = embedded.get(block);
  if (previous?.data === data && previous.mime === mime) return { kind: 'embedded', mime, block: index, digest: previous.digest };
  if (data.length % 4 !== 0 || !/^[A-Za-z\d+/]+={0,2}$/u.test(data)) return;
  const digest = createHash('sha256').update(mime).update(data).digest('base64url');
  embedded.set(block, { data, mime, digest });
  return { kind: 'embedded', mime, block: index, digest };
}

function imageReferences(text: string) {
  const references = new Set<string>();
  if (!text.includes('![')) return references;
  const tree = parser.parse(text);
  const definitions = new Map<string, string>();
  const visit = (node: Nodes, read: (node: Nodes) => void) => {
    read(node);
    if ('children' in node) for (const child of node.children) visit(child as Nodes, read);
  };
  visit(tree, node => { if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url); });
  visit(tree, node => {
    if (references.size >= 8) return;
    const reference = node.type === 'image' ? node.url : node.type === 'imageReference' ? definitions.get(node.identifier) : undefined;
    if (reference) references.add(reference);
  });
  return references;
}

export function webMessageImages(blocks: Content[], text: string, position: number, register: RegisterMedia): WebRemoteImage[] {
  const records: WebRemoteImage[] = [];
  for (let index = 0; index < Math.min(128, blocks.length); index++) {
    const source = messageImage(blocks[index], index);
    if (source) records.push(register(source, position));
    if (records.length >= 4) break;
  }
  for (const reference of imageReferences(text)) {
    const path = localReference(reference);
    if (path && validReference(path) && Object.hasOwn(imageTypes, extname(path).toLowerCase()))
      records.push({ ...register({ kind: 'image', reference }, position), reference });
  }
  return records;
}

export function webTurnOutputs(messages: Message[], position: number, text: string, running: boolean, register: RegisterMedia): WebRemoteOutput[] {
  let end = position + 1, start = position;
  for (; end < messages.length && end - position < maxTurnEntries; end++) {
    const message = messages[end];
    if (message.display === false) continue;
    if (isUserMessage(message)) break;
    if (message.role === 'assistant' && visibleInputBlocks(message).some(block => block.type === 'text' && block.text?.trim())) return [];
  }
  if ((running && end === messages.length) || end - position >= maxTurnEntries) return [];
  for (; start > 0 && end - start < maxTurnEntries; start--) {
    const previous = messages[start - 1];
    if (previous.display !== false && isUserMessage(previous)) break;
  }
  const turn = messages.slice(start, end).flatMap((message, index) =>
    message.display === false || message.desktopToolPending ? [] : [{ message, index: start + index }]);
  return turnArtifacts(text, turnOutputPaths(turn, process.platform), process.platform).flatMap<WebRemoteOutput>(output => {
    if (output.url) return [{ kind: 'website', label: output.label, desktopOnly: true }];
    if (!validReference(output.path)) return [];
    const reference = output.path.replaceAll('%', '%25');
    return [{ kind: output.kind, label: output.label, file: register({ kind: 'output', reference }, position) }];
  });
}

function matchesImage(mime: ImageMime, bytes: Buffer) {
  const header = bytes.subarray(0, 12).toString('latin1');
  switch (mime) {
    case 'image/png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/jpeg': return header.startsWith('\xff\xd8\xff');
    case 'image/gif': return /^GIF8[79]a/u.test(header);
    case 'image/webp': return header.startsWith('RIFF') && header.endsWith('WEBP');
    case 'image/svg+xml':
      // The renderer only consumes this in an img, never as a document or HTML.
      return /^(\s|<\?xml\s[^?]*\?>|<!--[\s\S]*?-->)*<svg[\s>]/u.test(bytes.subarray(0, 4096).toString('utf8'));
  }
}

export function readEmbeddedMedia(message: Message | undefined, source: EmbeddedSource) {
  if (!message || message.display === false) return;
  const block = visibleInputBlocks(message)[source.block];
  if (!block || messageImage(block, source.block)?.digest !== source.digest) return;
  const bytes = Buffer.from(block.data!, 'base64');
  if (bytes.length <= WEB_REMOTE_IMAGE_BYTES && matchesImage(source.mime, bytes)) return { bytes, mime: source.mime, size: bytes.length };
}

async function openRemoteFile(cwd: string, source: FileSource, signal: AbortSignal, metadataOnly: boolean) {
  if (signal.aborted) return;
  const file = await artifactFile(cwd, source.reference);
  const limit = source.kind === 'image' ? WEB_REMOTE_IMAGE_BYTES : WEB_REMOTE_OUTPUT_BYTES;
  if (!file.canOpen || file.size === undefined || file.size < 1 || file.size > limit || !validReference(file.path) || signal.aborted) return;
  const mime = source.kind === 'image' ? imageTypes[extname(file.path).toLowerCase()] : undefined;
  if (source.kind === 'image' && !mime) return;
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = await artifactFile(cwd, source.reference);
    if (!current.canOpen || current.path !== file.path) return;
    const [info, latest] = await Promise.all([handle.stat(), lstat(current.path)]);
    if (!info.isFile() || !latest.isFile() || info.nlink !== 1 || info.ino !== latest.ino || info.dev !== latest.dev || info.size !== latest.size
      || info.size < 1 || info.size > limit || signal.aborted) return;
    if (metadataOnly) return { size: info.size };
    const bytes = Buffer.allocUnsafe(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead || signal.aborted) return;
      offset += bytesRead;
    }
    if (mime && !matchesImage(mime, bytes)) return;
    return { bytes, mime, size: info.size };
  } finally { await handle.close(); }
}

export async function readTranscriptMedia(cwd: string, source: FileSource, signal: AbortSignal, metadataOnly = false):
Promise<{ bytes?: Buffer; mime?: ImageMime; size: number } | undefined> {
  if (signal.aborted || metadataOnly && source.kind !== 'output') return;
  return openRemoteFile(cwd, source, signal, metadataOnly).catch(() => undefined);
}
