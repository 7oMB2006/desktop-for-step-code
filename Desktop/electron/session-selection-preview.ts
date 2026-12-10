import { open, stat } from 'node:fs/promises';
import type { SessionSelectionPreview } from '../src/contracts';
import { managedSessionFile } from './session-deletion';

const HEADER_BYTES = 4096;
const TAIL_BYTES = 128 * 1024;
const effort = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 300;

/** Resolve only explicit settings on the selected, persisted leaf. If the
 * branch leaves the bounded window, do not guess from a reply or other branch. */
export function explicitSessionSelection(lines: string[], sessionId: string): SessionSelectionPreview {
  const entries = new Map<string, Record<string, unknown>>();
  let id: string | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { return { sessionId }; }
    if (entry?.type === 'session') continue;
    if (!identity(entry?.id) || entries.has(entry.id) || (entry.parentId !== null && !identity(entry.parentId)))
      return { sessionId };
    id = entry.id;
    entries.set(id!, entry);
  }
  const result: SessionSelectionPreview = { sessionId };
  const visited = new Set<string>();
  while (id) {
    if (visited.has(id)) return { sessionId };
    visited.add(id);
    const entry = entries.get(id);
    if (!entry) break;
    if (!result.model && entry.type === 'model_change' && identity(entry.provider) && identity(entry.modelId))
      result.model = { provider: entry.provider, id: entry.modelId, name: entry.modelId };
    if (!result.thinkingLevel && entry.type === 'thinking_level_change' && typeof entry.thinkingLevel === 'string' && effort.has(entry.thinkingLevel))
      result.thinkingLevel = entry.thinkingLevel;
    id = typeof entry.parentId === 'string' ? entry.parentId : undefined;
  }
  return result;
}

export async function readSessionSelection(root: string, path: string, sessionId: string): Promise<SessionSelectionPreview> {
  try {
    const canonical = await managedSessionFile(root, path);
    const file = await open(canonical, 'r');
    try {
      const before = await file.stat();
      if (!before.isFile()) return { sessionId };
      async function read(start: number, count: number) {
        const buf = Buffer.alloc(count);
        let end = 0;
        while (end < count) {
          const { bytesRead } = await file.read(buf, end, count - end, start + end);
          if (!bytesRead) throw new Error('Session metadata changed');
          end += bytesRead;
        }
        return buf;
      }
      const headerBytes = await read(0, Math.min(before.size, HEADER_BYTES));
      const newline = headerBytes.indexOf(10);
      if (newline === -1) return { sessionId };
      const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes.subarray(0, newline)));
      if (header?.type !== 'session' || header.id !== sessionId || header.version !== 3) return { sessionId };
      const start = Math.max(newline + 1, before.size - TAIL_BYTES);
      let tail = await read(start, before.size - start);
      if (start > newline + 1) {
        const boundary = tail.indexOf(10);
        if (boundary === -1) return { sessionId };
        tail = tail.subarray(boundary + 1);
      }
      const after = await stat(canonical);
      if (await managedSessionFile(root, path) !== canonical || ['size', 'dev', 'ino', 'mtimeMs', 'ctimeMs'].some(key =>
        before[key as 'size'] !== after[key as 'size'])) return { sessionId };
      return explicitSessionSelection(new TextDecoder('utf-8', { fatal: true }).decode(tail).split('\n'), sessionId);
    } finally { await file.close(); }
  } catch { return { sessionId }; }
}
