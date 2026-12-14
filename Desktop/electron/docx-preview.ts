import { posix } from 'node:path';
import { DOMParser, type Element } from '@xmldom/xmldom';
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import type { DocxBlock, DocxContent, DocxInline } from '../src/contracts';
import { imageMime } from './attachment-utils';
import { rasterPreviewWithinBudget } from './raster-preview-budget';

const OFFICE = 'http://schemas.openxmlformats.org';
const STRICT = 'http://purl.oclc.org/ooxml';
const WORD = [`${OFFICE}/wordprocessingml/2006/main`, `${STRICT}/wordprocessingml/main`];
const DRAWING = [`${OFFICE}/drawingml/2006/main`, `${STRICT}/drawingml/main`];
const DRAWING_WP = [`${OFFICE}/drawingml/2006/wordprocessingDrawing`, `${STRICT}/drawingml/wordprocessingDrawing`];
const OFFICE_REL = [`${OFFICE}/officeDocument/2006/relationships`, `${STRICT}/officeDocument/relationships`];
const PKG_REL = `${OFFICE}/package/2006/relationships`;
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const VML = 'urn:schemas-microsoft-com:vml';
const MiB = 1024 * 1024;
const images = new Map(Object.entries({
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml',
}));

function elements(element: Element) {
  const result: Element[] = [];
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) result.push(node as Element);
  }
  return result;
}
function inNamespace(element: Element, namespaces: string[]) {
  return !!element.namespaceURI && namespaces.includes(element.namespaceURI);
}
function word(element: Element, name: string) {
  return element.localName === name && inNamespace(element, WORD);
}
function child(element: Element, name: string) {
  return elements(element).find(node => word(node, name));
}
function attr(element: Element | undefined, namespaces: string[], name: string): string | undefined {
  if (!element) return;
  for (const namespace of namespaces) {
    const value = element.getAttributeNS(namespace, name);
    if (value !== null && value !== '') return value;
  }
}
function xml(buffer: Buffer): Element {
  const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf-16le'
    : buffer[0] === 0xfe && buffer[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
  if (/<!DOCTYPE/i.test(text)) throw new Error('DOCTYPE is not supported');
  const root = new DOMParser({ onError: () => { throw new Error('Invalid Office XML'); } })
    .parseFromString(text, 'application/xml').documentElement;
  if (!root) throw new Error('Missing Office XML');
  let count = 0;
  const check = (element: Element, depth: number) => {
    if (depth > 70 || ++count > 60_000) throw new Error('Office XML is too complex');
    for (const node of elements(element)) check(node, depth + 1);
  };
  check(root, 0);
  return root;
}
function packageTarget(part: string, target: string) {
  const decoded = decodeURIComponent(target);
  if (!decoded || /[:\\?#\x00-\x1f]/.test(decoded) || decoded.startsWith('//')) return;
  const path = posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : posix.join(posix.dirname(part), decoded));
  if (path !== '.' && path !== '..' && !path.startsWith('../') && !path.endsWith('/')) return path;
}
function relationships(buffer: Buffer | undefined, part = '') {
  const result = new Map<string, { part: string; type: string }>();
  if (!buffer) return result;
  const root = xml(buffer);
  if (root.localName !== 'Relationships' || root.namespaceURI !== PKG_REL) return result;
  for (const element of elements(root)) {
    if (element.localName !== 'Relationship' || element.namespaceURI !== PKG_REL) continue;
    if ((element.getAttribute('TargetMode') ?? 'Internal') !== 'Internal') continue;
    const id = element.getAttribute('Id'), type = element.getAttribute('Type'), target = element.getAttribute('Target');
    if (!id || !type || !target) continue;
    try {
      const resolved = packageTarget(part, target);
      if (resolved) result.set(id, { part: resolved, type });
    } catch { /* Ignore malformed relationship targets. */ }
  }
  return result;
}
function relationshipType(type: string, name: string) {
  return OFFICE_REL.some(prefix => type === `${prefix}/${name}`);
}
async function readPart(zip: ZipFile, entry: Entry | undefined, limit: number) {
  if (!entry || entry.uncompressedSize > limit || ![0, 8].includes(entry.compressionMethod)
    || (entry.generalPurposeBitFlag & 1)) return;
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('Office part is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function passiveImage(media: Buffer, mime: string) {
  // SVG is consumed only as a data URL on an img, never as document markup.
  if (mime === 'image/svg+xml') return true;
  const gif = ['GIF87a', 'GIF89a'].includes(media.toString('latin1', 0, 6));
  return (gif ? 'image/gif' : imageMime(media)) === mime && rasterPreviewWithinBudget(media, mime);
}

function outline(properties: Element | undefined) {
  if (!properties) return;
  const value = attr(child(properties, 'outlineLvl'), WORD, 'val');
  if (value && /^[0-5]$/.test(value)) return Number(value) + 1;
}
function styleHeadings(buffer: Buffer | undefined) {
  const result = new Map<string, number>();
  if (!buffer) return result;
  const root = xml(buffer);
  for (const style of elements(root)) {
    if (!word(style, 'style') || attr(style, WORD, 'type') !== 'paragraph') continue;
    const id = attr(style, WORD, 'styleId');
    const name = attr(child(style, 'name'), WORD, 'val');
    const heading = outline(child(style, 'pPr')) ?? Number(name?.match(/^heading\s*([1-6])$/i)?.[1]);
    if (id && heading) result.set(id, heading);
  }
  return result;
}
function enabled(properties: Element | undefined, name: string) {
  const property = properties && child(properties, name);
  return !!property && !['false', '0', 'off', 'none'].includes(attr(property, WORD, 'val') ?? '');
}
function nodesWithin(element: Element, visit: (node: Element) => void) {
  for (const node of elements(element)) {
    visit(node);
    nodesWithin(node, visit);
  }
}

export async function readDocx(buffer: Buffer): Promise<DocxContent> {
  const zip = await fromBufferPromise(buffer, { lazyEntries: true, autoClose: false, strictFileNames: true });
  try {
    if (zip.entryCount > 4_096) throw new Error('Too many Office parts');
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      if (entries.has(entry.fileName)) throw new Error('Duplicate Office part');
      entries.set(entry.fileName, entry);
    }
    const rootRelations = relationships(await readPart(zip, entries.get('_rels/.rels'), 256 * 1024));
    const documentPart = [...rootRelations.values()].find(relation => relationshipType(relation.type, 'officeDocument'))?.part;
    if (!documentPart) throw new Error('Missing Word document');
    const source = await readPart(zip, entries.get(documentPart), 2 * MiB);
    if (!source) throw new Error('Word document unavailable');
    const root = xml(source);
    const body = word(root, 'document') && child(root, 'body');
    if (!body) throw new Error('Missing Word body');
    const relPath = posix.join(posix.dirname(documentPart), '_rels', `${posix.basename(documentPart)}.rels`);
    const relations = relationships(await readPart(zip, entries.get(relPath), 512 * 1024), documentPart);
    const stylePart = [...relations.values()].find(relation => relationshipType(relation.type, 'styles'))?.part;
    const headings = styleHeadings(stylePart ? await readPart(zip, entries.get(stylePart), MiB) : undefined);
    const requestedImages = new Map<string, string>();

    const alternate = (element: Element) => elements(element).find(node => node.namespaceURI === MC && node.localName === 'Fallback')
      ?? elements(element).find(node => node.namespaceURI === MC && node.localName === 'Choice');
    const inlines = (container: Element, style: Partial<{ bold: boolean; italic: boolean; underline: boolean }> = {}): DocxInline[] =>
      elements(container).flatMap((element): DocxInline[] => {
        if (element.namespaceURI === MC && element.localName === 'AlternateContent') {
          const branch = alternate(element);
          return branch ? inlines(branch, style) : [];
        }
        if (!inNamespace(element, WORD)) return [];
        switch (element.localName) {
          case 'r': {
            const props = child(element, 'rPr');
            return inlines(element, { bold: enabled(props, 'b'), italic: enabled(props, 'i'), underline: enabled(props, 'u') });
          }
          case 't': return [{ kind: 'text', text: element.textContent ?? '', ...style }];
          case 'tab': return [{ kind: 'text', text: '\t', ...style }];
          case 'br': case 'cr': return [{ kind: 'text', text: '\n', ...style }];
          case 'hyperlink': case 'sdt': case 'sdtContent': case 'smartTag': case 'customXml': case 'ins': case 'fldSimple':
            return inlines(element, style);
          case 'drawing': case 'pict': {
            let alt = '', id: string | undefined;
            nodesWithin(element, node => {
              if (node.localName === 'docPr' && inNamespace(node, DRAWING_WP)) alt = node.getAttribute('descr') || node.getAttribute('title') || '';
              if ((node.localName === 'blip' && inNamespace(node, DRAWING)) || (node.localName === 'imagedata' && node.namespaceURI === VML)) {
                id ??= attr(node, OFFICE_REL, 'embed') ?? attr(node, OFFICE_REL, 'id');
              }
            });
            const relation = id && relations.get(id);
            if (relation && relationshipType(relation.type, 'image') && images.has(posix.extname(relation.part).toLowerCase())) {
              if (!requestedImages.has(relation.part) && requestedImages.size < 96) {
                requestedImages.set(relation.part, `image-${requestedImages.size + 1}`);
              }
              return [{ kind: 'image', resource: requestedImages.get(relation.part), alt }];
            }
            return [{ kind: 'image', alt }];
          }
          default: return [];
        }
      });
    const blocks = (container: Element): DocxBlock[] => elements(container).flatMap((element): DocxBlock[] => {
      if (word(element, 'p')) {
        const props = child(element, 'pPr');
        const style = props && attr(child(props, 'pStyle'), WORD, 'val');
        const heading = outline(props) ?? (style ? headings.get(style) ?? Number(style.match(/^heading\s*([1-6])$/i)?.[1]) : undefined);
        return [{ kind: 'paragraph', heading: heading || undefined, content: inlines(element) }];
      }
      if (word(element, 'tbl')) {
        const rows = elements(element).filter(row => word(row, 'tr')).map(row => ({
          cells: elements(row).filter(cell => word(cell, 'tc')).map(cell => {
            const props = child(cell, 'tcPr');
            const span = Number(props && attr(child(props, 'gridSpan'), WORD, 'val'));
            return { span: Number.isInteger(span) && span >= 2 && span <= 63 ? span : 1, blocks: blocks(cell) };
          }),
        }));
        return [{ kind: 'table', rows }];
      }
      if (word(element, 'sdt') || word(element, 'sdtContent') || word(element, 'customXml') || word(element, 'ins')) return blocks(element);
      if (element.namespaceURI === MC && element.localName === 'AlternateContent') {
        const branch = alternate(element);
        return branch ? blocks(branch) : [];
      }
      return [];
    });
    const content: DocxContent = { blocks: blocks(body), images: {} };
    let remaining = 12 * MiB;
    for (const [part, key] of requestedImages) {
      if (!remaining) break;
      const mime = images.get(posix.extname(part).toLowerCase())!;
      const media = await readPart(zip, entries.get(part), Math.min(remaining, mime === 'image/svg+xml' ? MiB : 6 * MiB));
      if (!media?.length) continue;
      remaining -= media.length;
      if (passiveImage(media, mime)) content.images[key] = `data:${mime};base64,${media.toString('base64')}`;
    }
    return content;
  } finally { zip.close(); }
}
