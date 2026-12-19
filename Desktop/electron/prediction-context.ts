import type { Nodes } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { decodeString } from 'micromark-util-decode-string';
import { createBoundedSecretRedactor, hasTrailingSensitiveLabel } from './feedback-upstream/secret-redaction';
import { attachmentPresentation } from '../src/attachment-references';
import { quotePresentation } from '../src/chat-quotes';

const parser = unified().use(remarkParse).freeze();
const marker = /\[(?:文件|链接|代码)\]/gu;
const credential = /(?:api[_ -]?key|password|secret|token|密码|密钥|cookie|authorization)["']?\s*[:=：]|bearer\s+|(?:sk|ghp)[_-][\w-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY/iu;
const link = /(?:[a-z][a-z\d+.-]{1,30}:\/\/|stepcode-desktop:|mailto:|www\.)[^\s<>"'`，。！？；]*/giu;
// Unquoted paths can contain spaces. Prefer losing the rest of a clause to sending a path fragment.
const path = /(?:file:\/+|[a-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|\/(?=[^\s/])|@?[\w.-]{1,128}[\\/](?=[^\s]))[^\r\n"'`<>，。！？；、]*/giu;
const fileName = /(?:@?[\w.-]{1,255}\.(?:[cm]?[jt]sx?|py|rs|go|java|cpp|css|html|json|ya?ml|toml|sql|md|txt|pdf|docx?|xlsx?|pptx?|png|jpe?g|log)|\.(?:env|npmrc|gitignore|gitconfig)(?:\.[\w.-]+)?)(?![\w]|\.\w)/giu;

function blocked(text: string) {
  if (text.length > 32768 || credential.test(text) || hasTrailingSensitiveLabel(text) || /data:[^,\s]*;base64,/iu.test(text)) return true;
  const scan = createBoundedSecretRedactor().redact(text);
  return scan.status !== 'ready' || scan.value !== text;
}

function reference(url: string) {
  return /^(?:file:|[a-z]:[\\/]|[./~\\])/iu.test(url) || !url.includes(':') ? '[文件]' : '[链接]';
}

function maskPlain(text: string) {
  return text.replace(/^(?:[^\r\n]{1,80}[ \t])?https?:\/\/[^\s，。！？；]+[ \t]*$/gimu,
    line => /[\r\n]/u.test(text) || /^(?:sources?|来源|参考)[:：]/iu.test(line) ? '[链接]' : line)
    .replace(/file:\/+[^\r\n"'`<>，。！？；、]*/giu, '[文件]')
    .replace(link, url => /^file:/iu.test(url) ? '[文件]' : '[链接]')
    .replace(path, '[文件]').replace(fileName, '[文件]');
}

// Drafts, local history and generated suggestions are inserted verbatim, never with placeholders.
export function privatePredictionText(value: string) {
  if (!value) return false;
  if (value.length > 32768 || /`|~~~|\]\s*\(|\[(?:文件|链接|代码)\]|(?:^|\s)@\S/iu.test(value)) return true;
  const decoded = decodeString(value);
  return maskPlain(value) !== value || maskPlain(decoded) !== decoded || blocked(value) || decoded !== value && blocked(decoded);
}

function maskedMarkdown(text: string) {
  if (!/[`~[<!&\\]|^(?: {4}|\t)/mu.test(text)) return maskPlain(text);
  const parts: string[] = [];
  let cursor = 0;
  function visit(node: Nodes) {
    let replacement: string | undefined;
    switch (node.type) {
      case 'link': case 'image': case 'definition': replacement = reference(node.url); break;
      case 'linkReference': case 'imageReference': replacement = '[链接]'; break;
      case 'inlineCode': {
        const masked = maskPlain(node.value);
        replacement = masked.includes('[文件]') ? '[文件]' : masked.includes('[链接]') ? '[链接]' : '[代码]';
        break;
      }
      case 'code': case 'html': replacement = '[代码]'; break;
      default:
        if ('children' in node) node.children.forEach(visit);
        return;
    }
    const start = node.position!.start.offset!, end = node.position!.end.offset!;
    parts.push(text.slice(cursor, start), replacement);
    cursor = end;
  }
  visit(parser.parse(text));
  parts.push(text.slice(cursor));
  return maskPlain(parts.join(''));
}

export function predictionContext(raw: string, user: boolean, limit: number) {
  try {
    // Scan before dropping code, attachments or long prefixes, including escaped credential labels.
    if (blocked(raw)) return '';
    const decoded = decodeString(raw);
    if (decoded !== raw && blocked(decoded)) return '';
    const body = user ? attachmentPresentation(raw)?.draft ?? raw : raw;
    const text = (user ? quotePresentation(body)?.draft ?? body : body).trim();
    if (!text || text.startsWith('/')) return '';
    const masked = maskedMarkdown(text).trim() + (body !== raw ? ' [文件]' : '');
    const tail = masked.slice(-limit).replace(/^(?:文件|链接|代码|件|接|码)?\]/u, '').trim();
    const prose = tail.replace(marker, ' ');
    if (!/[\p{L}\p{N}]/u.test(prose) || tail.startsWith('/') || privatePredictionText(prose)) return '';
    return tail;
  } catch { return ''; }
}
