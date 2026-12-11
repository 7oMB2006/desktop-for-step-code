import { open, stat } from 'node:fs/promises';
import { setImmediate as yieldToMain } from 'node:timers/promises';
import type { SessionSelectionPreview } from '../src/contracts';
import { managedSessionFile } from './session-deletion';

const HEADER_BYTES = 4096;
const CHUNK_BYTES = 64 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 128_000;
const LOOKUP_MS = 2_000;
const effort = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 300;

type NodeSelection = Pick<SessionSelectionPreview, 'model' | 'thinkingLevel'> & { parentId: string | null };

/** Index lineage and explicit choices only. Never retain message bodies or
 * treat an assistant reply (or a sibling's later selection) as saved intent. */
class SelectionIndex {
  private entries = new Map<string, NodeSelection>();
  private leaf?: string;

  append(line: string) {
    if (!line.trim()) return;
    const node = JSON.parse(line);
    if (this.entries.size >= MAX_ENTRIES || node?.type === 'session' || !identity(node?.id) || this.entries.has(node.id)
      || (node.parentId !== null && !this.entries.has(node.parentId))) throw new Error('Invalid session lineage');
    const entry: NodeSelection = { parentId: node.parentId };
    if (node.type === 'model_change') {
      if (!identity(node.provider) || !identity(node.modelId)) throw new Error('Invalid saved model');
      entry.model = { provider: node.provider, id: node.modelId, name: node.modelId };
    }
    if (node.type === 'thinking_level_change') {
      if (!effort.has(node.thinkingLevel)) throw new Error('Invalid saved effort');
      entry.thinkingLevel = node.thinkingLevel;
    }
    this.leaf = node.id;
    this.entries.set(node.id, entry);
  }

  selection(sessionId: string): SessionSelectionPreview {
    let id = this.leaf;
    const result: SessionSelectionPreview = { sessionId };
    while (id && (!result.model || !result.thinkingLevel)) {
      const entry = this.entries.get(id)!;
      if (entry.model && !result.model) result.model = entry.model;
      if (entry.thinkingLevel && !result.thinkingLevel) result.thinkingLevel = entry.thinkingLevel;
      id = entry.parentId ?? undefined;
    }
    return result;
  }
}

export function explicitSessionSelection(lines: string[], sessionId: string): SessionSelectionPreview {
  try {
    const index = new SelectionIndex();
    for (const line of lines) index.append(line);
    return index.selection(sessionId);
  } catch { return { sessionId }; }
}

async function scan(root: string, path: string, sessionId: string, signal: AbortSignal): Promise<SessionSelectionPreview> {
  signal.throwIfAborted();
  try {
    const canonical = await managedSessionFile(root, path);
    signal.throwIfAborted();
    const file = await open(canonical, 'r');
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > MAX_BYTES) return { sessionId };
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const index = new SelectionIndex();
      let headerRead = false;
      let fragments: Buffer[] = [], lineBytes = 0;
      const append = (fragment: Buffer, end: boolean) => {
        lineBytes += fragment.length;
        if (lineBytes > (headerRead ? MAX_LINE_BYTES : HEADER_BYTES)) throw new Error('Session preview line budget exceeded');
        if (!end) { fragments.push(fragment); return; }
        const line = decoder.decode(fragments.length ? Buffer.concat([...fragments, fragment], lineBytes) : fragment);
        fragments = []; lineBytes = 0;
        if (headerRead) index.append(line);
        else {
          const header = JSON.parse(line);
          if (header?.type !== 'session' || header.id !== sessionId || header.version !== 3)
            throw new Error('Session identity changed');
          headerRead = true;
        }
      };
      // Do not monopolize Electron's main loop even on a warm filesystem.
      for (let offset = 0; offset < before.size;) {
        signal.throwIfAborted();
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, before.size - offset));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
        if (!bytesRead) throw new Error('Session metadata changed');
        signal.throwIfAborted();
        const bytes = chunk.subarray(0, bytesRead);
        let start = 0;
        for (let end = bytes.indexOf(10, start); end >= 0; end = bytes.indexOf(10, start)) {
          append(bytes.subarray(start, end), true);
          start = end + 1;
        }
        if (start < bytesRead) append(bytes.subarray(start), false);
        offset += bytesRead;
        await yieldToMain(undefined, { signal });
      }
      if (lineBytes) append(Buffer.alloc(0), true);
      const after = await stat(canonical);
      if (await managedSessionFile(root, path) !== canonical || signal.aborted
        || (['size', 'dev', 'ino', 'mtimeMs', 'ctimeMs'] as const).some(key => before[key] !== after[key])) return { sessionId };
      return index.selection(sessionId);
    } finally { await file.close(); }
  } catch { return { sessionId }; }
}

export async function readSessionSelection(root: string, path: string, sessionId: string, owner: AbortSignal): Promise<SessionSelectionPreview> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(LOOKUP_MS)]);
  if (signal.aborted) return { sessionId };
  // A delayed filesystem operation must not keep a preview (or held send) waiting.
  let finish: () => void;
  const expired = new Promise<SessionSelectionPreview>(resolve => {
    finish = () => resolve({ sessionId });
    signal.addEventListener('abort', finish, { once: true });
  });
  try { return await Promise.race([scan(root, path, sessionId, signal), expired]); }
  finally { signal.removeEventListener('abort', finish!); }
}
