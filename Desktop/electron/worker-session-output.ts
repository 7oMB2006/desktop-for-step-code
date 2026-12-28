import { createHash } from 'node:crypto';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { Content, Message, RuntimeEvent } from '../src/contracts';
import { toolPresentation } from '../src/conversation-presentation';
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_IMAGE_BATCH_BYTES } from '../src/attachment-limits';
import { redactDiffText, sensitiveDiffPath } from '../src/review-source';
import { imageFileName, imageMime } from './attachment-utils';

export const sessionHash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const prose = (m: Message) => typeof m.content === 'string' ? m.content
  : m.content?.filter(b => b.type === 'text').map(b => b.text).join('') ?? '';

// Preserve old text-only receipts and bind all image blocks, including order, on new ones.
export function contentDigest(text: string, blocks: Message['content'], timestamp?: number) {
  const images = Array.isArray(blocks) ? blocks.filter(b => b.type === 'image').map(b => [b.mimeType, b.data]) : [];
  return sessionHash(...(timestamp === undefined ? [] : [timestamp]), text, ...(images.length ? [images] : []));
}

export function outputDigest(m: Message) {
  if (m.incomplete || m.stopReason !== 'stop' || m.display === false || m.desktopImported || m.excludeFromContext) return;
  const text = prose(m);
  if (text || Array.isArray(m.content) && m.content.some(b => b.type === 'image' && b.data))
    return contentDigest(text, m.content, m.timestamp);
}

export type SessionArtifact = {
  id: string; name: string; source: 'assistant-image' | 'write-input' | 'code-block'; size: number; sha256: string; mime: string;
};

const markdown = unified().use(remarkParse).freeze();
const extensions = new Map(Object.entries({
  html: 'html', css: 'css', svg: 'svg', js: 'js', javascript: 'js', ts: 'ts', typescript: 'ts', jsx: 'jsx', tsx: 'tsx',
  json: 'json', yaml: 'yaml', python: 'py', py: 'py', sh: 'sh', bash: 'sh', sql: 'sql', go: 'go', java: 'java',
  c: 'c', cpp: 'cpp', rust: 'rs', md: 'md', markdown: 'md', text: 'txt', txt: 'txt',
}));

function codeBlocks(text: string) {
  if (text.length > 200_000 || !/^(?: {0,3})(?:`{3,}|~{3,})/mu.test(text)) return [];
  // CommonMark also parses an unterminated fence as code. Only offer explicit,
  // closed, top-level blocks. Ignore suggested filenames, links and metadata.
  try {
    return markdown.parse(text).children.flatMap(node => {
      if (node.type !== 'code' || !node.lang || !node.position) return [];
      const ext = extensions.get(node.lang.toLowerCase());
      if (!ext) return [];
      const raw = text.slice(node.position.start.offset, node.position.end.offset);
      const start = /^(`{3,}|~{3,})/u.exec(raw)?.[1], end = /\r?\n {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(raw)?.[1];
      return start && end?.startsWith(start) ? [{ ext, text: node.value }] : [];
    });
  } catch { return []; }
}

function outputName(cwd: string, path: unknown) {
  if (typeof path !== 'string' || !path.length || path.length > 1024 || /^[\\/]{2}/u.test(path)
    || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(path) || /[:<>|"?*]/u.test(path.replace(/^[A-Za-z]:[\\/]/u, ''))) return;
  const file = relative(cwd, resolve(cwd, path));
  if (!file || isAbsolute(file) || file.split(sep).some(part => part.startsWith('.') || sensitiveDiffPath(part))) return;
  const name = basename(file);
  if (Buffer.byteLength(name) <= 180 && !/[\\/]/u.test(name)) return name;
}

// Project the bytes the model actually supplied. Never dereference a link, a reported
// path, an editor patch, an unpaired tool result, or a file that may since have changed.
export function sessionArtifacts(cwd: string, receipt: string, turn: Message[]) {
  const results: { descriptor: SessionArtifact; bytes: Buffer }[] = [];
  const last = turn.at(-1);
  if (!last || last.role !== 'assistant' || !outputDigest(last) || turn.some(m => m.role === 'user')) return results;
  const calls = new Map<string, Content>();
  const ids = new Set<string>(), completed = new Set<string>(), ambiguous = new Set<string>();
  for (const m of turn) {
    if (m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) {
      if (b.type !== 'toolCall' || !b.id) continue;
      if (ids.has(b.id)) ambiguous.add(b.id);
      ids.add(b.id);
    }
    if (m.role === 'toolResult' && m.toolCallId) {
      if (completed.has(m.toolCallId)) ambiguous.add(m.toolCallId);
      completed.add(m.toolCallId);
    }
  }
  let total = 0;
  const add = (name: string, source: SessionArtifact['source'], mime: string, bytes: Buffer) => {
    if (!bytes.length || bytes.length + total > MAX_IMAGE_BATCH_BYTES || results.length >= MAX_ATTACHMENTS) return;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const id = sessionHash(receipt, results.length, name, source, mime, sha256);
    results.push({ descriptor: { id, name, source, mime, size: bytes.length, sha256 }, bytes });
    total += bytes.length;
  };
  const addText = (name: string, source: 'write-input' | 'code-block', text: unknown) => {
    if (typeof text === 'string' && text.length <= MAX_IMAGE_BATCH_BYTES - total && !text.includes('\0')
      && !/\p{Cs}/u.test(text) && redactDiffText(text) === text) add(name, source, 'text/plain', Buffer.from(text));
  };
  for (const m of turn) {
    if (m.display === false || m.excludeFromContext || m.desktopImported || m.desktopToolPending || m.incomplete) continue;
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === 'toolCall' && b.id && !ambiguous.has(b.id)) calls.set(b.id, b);
        if (m !== last || b.type !== 'image' || !b.data || b.data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) continue;
        const bytes = Buffer.from(b.data, 'base64');
        if (b.mimeType && bytes.length <= MAX_IMAGE_BYTES && imageMime(bytes) === b.mimeType && bytes.toString('base64') === b.data)
          add(imageFileName(`image-${results.length + 1}`, b.mimeType), 'assistant-image', b.mimeType, bytes);
      }
    }
    if (m.role !== 'toolResult' || !m.toolCallId) continue;
    const call = calls.get(m.toolCallId);
    if (!call || m.isError !== false || call.name !== m.toolName || (call.name !== 'write' && call.name !== 'write_file')) continue;
    const args = call.arguments as Record<string, unknown> | undefined;
    const name = outputName(cwd, args?.path);
    if (name) addText(name, 'write-input', args?.content);
  }
  for (const [i, block] of codeBlocks(prose(last)).entries()) {
    if (results.length === MAX_ATTACHMENTS) break;
    addText(`code-${i + 1}.${block.ext}`, 'code-block', block.text);
  }
  return results;
}

export function activityFor(name: unknown) {
  if (typeof name !== 'string' || name.length > 128) return 'other';
  if (name === 'list' || name === 'list_files') return 'list';
  if (name === 'web_search') return 'search';
  if (name === 'shell') return 'command';
  if (name === 'subagent' || name === 'agent_send') return 'delegate';
  switch (toolPresentation(name, undefined, true, 'en').kind) {
    case 'read': return 'read';
    case 'folder': return 'list';
    case 'web': case 'search': return 'search';
    case 'write': case 'edit': return 'write';
    case 'command': return 'command';
    default: return 'other';
  }
}

export type ToolActivity = ReturnType<typeof activityFor>;
export function toolOutcome(category: ToolActivity, event: RuntimeEvent) {
  if (event.executed === false || event.notExecuted?.kind === 'blocked' || event.notExecuted?.kind === 'not_run'
    || event.cancelled || event.aborted || event.isError || event.result?.isError) return 'failed';
  // Match the native transcript's structured exit-code and then_run checks.
  // Never retain result text, commands, raw tool names or descriptive labels.
  const name = category === 'command' ? 'bash' : category === 'write' ? 'write_file' : '';
  const { state } = toolPresentation(name, { role: 'toolResult', content: '', details: event.result?.details }, false, 'en');
  if (state === 'failed' || state === 'stopped') return 'failed';
  return state === 'done' && (event.isError === false || event.result?.isError === false) ? 'completed' : 'unknown';
}
type ToolCounts = { completed: number; failed: number; unknown?: number };
export interface SessionEvidence {
  tools: ToolCounts & { started: number };
  byCategory?: Partial<Record<ToolActivity, ToolCounts>>;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; reports: number };
  durationMs: number;
  failure?: 'incomplete' | 'length' | 'error' | 'no-final-output' | 'not-submitted' | 'rejected';
}
export function addUsage(evidence: SessionEvidence, m: Message) {
  const usage = m.usage;
  if (!usage) return;
  const keys = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
  if (!keys.every(k => Number.isSafeInteger(usage[k]) && usage[k] >= 0) || !keys.some(k => usage[k] > 0)) return;
  const sum = evidence.usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reports: 0 };
  sum.reports++;
  for (const k of keys) sum[k] += usage[k];
}
