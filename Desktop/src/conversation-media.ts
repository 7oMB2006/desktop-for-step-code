import type { Element } from 'hast';
import { localReference } from './turn-artifacts';

// The Markdown AST identifies the code block, but also accepts a fence closed by EOF.
export function diagramFence(pre: Element | undefined, markdown: string, stableEnd = true) {
  const code = pre?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code' || !Array.isArray(code.properties.className)) return;
  const classes = code.properties.className.map(name => String(name).toLowerCase());
  const kind = (['mermaid', 'svg'] as const).find(name => classes.includes(`language-${name}`));
  if (!kind) return;
  const from = pre?.position?.start.offset, to = pre?.position?.end.offset;
  if (from === undefined || to === undefined || !code.children.every(child => child.type === 'text')) return;
  if (!stableEnd && !/^[\r\n]/u.test(markdown.slice(to, to + 1))) return;
  const lines = markdown.slice(from, to).split(/\r\n?|\n/);
  const opening = /^[ \t]*(`{3,}|~{3,})/u.exec(lines[0])?.[1];
  const closing = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/u.exec(lines.at(-1)!)?.[1];
  if (!opening || !closing || lines.length < 2 || opening[0] !== closing[0] || closing.length < opening.length) return;
  const source = code.children.map(child => child.value).join('').replace(/\n$/u, '');
  // A fence-like line with too much indentation can still be part of the source.
  if (source && source.split(/\r\n?|\n/).length > lines.length - 2) return;
  return { kind, source };
}

export function conversationImageReference(value?: string): boolean {
  const path = localReference(value);
  return !!path && /\.(?:png|jpe?g|webp)$/iu.test(path)
    && !/^(?:[\\/]{2}|[\\/][.][\\/])/u.test(path)
    && !/[\u0000-\u001f]/u.test(path);
}

export function isConversationRasterUrl(src?: string): src is string {
  return !!src && src.length <= 14_000_000
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/]+={0,2}$/u.test(src);
}
