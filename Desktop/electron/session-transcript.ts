import type { GuardStopReason, Message } from '../src/contracts';
import { importSourceNames } from '../src/session-import';
import { activeHistory, type HistoryEntry } from './session-branching';

type Entry = HistoryEntry & {
  imported?: { source?: string; sessionId?: string; itemId?: string };
  data?: unknown;
  customType?: string; content?: Message['content']; display?: boolean;
  details?: Message['details']; timestamp?: string; summary?: string;
};
export const isImportedHistoryEntry = (entry: Entry) => Object.hasOwn(importSourceNames, entry.imported?.source ?? '')
  && typeof entry.imported?.sessionId === 'string' && typeof entry.imported?.itemId === 'string';
const historicalCallId = (entry: Entry, id: string) => `desktop-import:${JSON.stringify([entry.imported?.source, entry.imported?.sessionId, id])}`;

// The transcript follows the saved branch, not the model's compacted context.
export function sessionTranscript(entries: Entry[], leafId: string | null): Message[] {
  return sessionTranscriptState(entries, leafId).messages;
}

export function guardStopReason(value: unknown): GuardStopReason | undefined {
  if (value === 'single_turn_loop' || value === 'repeated_reasoning_no_progress' || value === 'repeated_tool_calls') return value;
}

export function lastGuardTool(messages: Message[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user' || message.desktopImported) break;
    if (message.role === 'assistant' && message.display !== false && Array.isArray(message.content)
      && message.content.some(block => block.type === 'toolCall')) return index;
  }
}

export function sessionTranscriptState(entries: Entry[], leafId: string | null) {
  const path = activeHistory(entries, leafId);
  const imported = path.some(isImportedHistoryEntry);
  let stop: { id: string; reason: GuardStopReason; toolIndex?: number } | undefined;
  let stopOffset = 0;
  const messages: Message[] = [];
  for (const entry of path) {
    if (entry.type === 'custom' && !entry.imported && entry.data && typeof entry.data === 'object'
      && 'version' in entry.data && entry.data.version === 1) {
      if (entry.customType === 'step-task-resume') stop = undefined;
      if (entry.customType === 'step-task-stop' && 'reason' in entry.data) {
        const reason = guardStopReason(entry.data.reason);
        if (reason) {
          stop = { id: entry.id, reason };
          stopOffset = messages.length;
          const tool = reason === 'repeated_tool_calls' ? lastGuardTool(messages) : undefined;
          if (tool !== undefined) stop.toolIndex = tool;
        }
      }
    }
    if (entry.type === 'message' && entry.message) {
      const historical = isImportedHistoryEntry(entry);
      const message = entry.message;
      messages.push({
        ...message, content: message.content ?? [], entryId: entry.id,
        ...(historical ? {
          desktopImported: true, usage: undefined,
          ...(message.role === 'toolResult' && message.toolCallId
            ? { toolCallId: historicalCallId(entry, message.toolCallId) } : {}),
          ...(Array.isArray(message.content) ? { content: message.content.map(block =>
            block.type === 'toolCall' ? { ...block, historical: true,
              ...(block.id ? { id: historicalCallId(entry, block.id) } : {}) } : block) } : {}),
        } : {}),
      });
    }
    if (entry.type === 'custom_message' && entry.customType) messages.push({
      role: 'custom', customType: entry.customType, content: entry.content ?? [],
      display: entry.display, details: entry.details, entryId: entry.id,
      timestamp: Date.parse(entry.timestamp ?? ''),
    });
    if (imported && entry.type === 'compaction' && entry.summary) messages.push({
      role: 'custom', customType: 'imported-compaction', content: entry.summary,
      desktopImported: true, entryId: entry.id, timestamp: Date.parse(entry.timestamp ?? ''),
    });
  }
  return { messages, stop, stopOffset };
}
