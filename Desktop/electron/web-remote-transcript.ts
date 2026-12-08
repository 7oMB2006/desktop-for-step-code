import type { Message } from '../src/contracts';
import type { WebRemoteMessage, WebRemoteMessagePart, WebRemoteToolKind, WebRemoteTranscript } from '../src/web-remote';
import { visibleInputBlocks } from '../src/ultracode-input';
import { toolPresentation } from '../src/conversation-presentation';
import { quotePresentation } from '../src/chat-quotes';
import { isUserMessage } from '../src/user-message';
import { webMessageImages, webTurnOutputs, type RegisterMedia } from './web-remote-media';

const kinds = new Set<string>(['read', 'write', 'edit', 'command', 'search', 'folder', 'web']);

export function webTranscriptPage(messages: Message[], end: number, cursor?: (offset: number) => string, running = false,
  mobile = false, registerMedia?: RegisterMedia): WebRemoteTranscript {
  const page: WebRemoteTranscript = { messages: [] };
  const results = new Map<string, Message>();
  let bytes = 0;
  for (let position = end - 1; position >= 0; position--) {
    const message = messages[position];
    if (message.role === 'toolResult' && message.toolCallId && message.display !== false && !results.has(message.toolCallId))
      results.set(message.toolCallId, message);
    if (message.display === false) continue;
    const role = (mobile ? isUserMessage(message) : message.role === 'user') ? 'user'
      : message.role === 'assistant' ? 'assistant' : undefined;
    if (!role) continue;
    const parts: WebRemoteMessagePart[] = [];
    let text = '', lastProse = '', truncated = false, tools = 0;
    const blocks = visibleInputBlocks(message);
    if (blocks.length > 128) truncated = true;
    for (const block of blocks.slice(0, 128)) {
      if (message.role === 'assistant' && block.type === 'toolCall') {
        if (++tools > 40) { truncated = true; continue; }
        const kind = toolPresentation(block.name ?? '', undefined, false, 'en').kind;
        const result = block.id ? results.get(block.id) : undefined;
        const tool = { kind: kinds.has(kind) ? kind as WebRemoteToolKind : 'other' as const,
          state: result && !result.desktopToolPending ? result.isError ? 'failed' as const : 'done' as const
            : running ? 'running' as const : 'unknown' as const };
        const last = parts.at(-1);
        if (last?.type === 'tools') last.items.push(tool);
        else parts.push({ type: 'tools', items: [tool] });
        continue;
      }
      if (block.type !== 'text' || typeof block.text !== 'string' || !block.text.trim()) continue;
      const separator = text ? '\n\n' : '';
      const remaining = 16_000 - text.length - separator.length;
      if (remaining <= 0) { truncated = true; continue; }
      const piece = block.text.slice(0, remaining).replace(/[\ud800-\udbff]$/u, '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '').replace(/[\ud800-\udfff]/gu, '\ufffd');
      text += separator + piece;
      lastProse = piece;
      if (tools || message.role === 'assistant') parts.push({ type: 'text', text: piece });
      if (piece.length < block.text.length) truncated = true;
    }
    const presentation = mobile && role === 'user' && !truncated ? quotePresentation(text) : null;
    const quoted = presentation && presentation.quotes.length <= 8 ? presentation : null;
    const prose = quoted ? quoted.draft : text;
    const images = registerMedia ? webMessageImages(blocks, prose, position, registerMedia) : [];
    if (!text && !tools && !images.length) continue;
    const outputs = registerMedia && role === 'assistant' && lastProse
      ? webTurnOutputs(messages, position, lastProse, running, registerMedia) : [];
    const entry: WebRemoteMessage = { position, role, text: prose, truncated,
      ...(message.timestamp && Number.isSafeInteger(message.timestamp) && message.timestamp > 0 ? { timestamp: message.timestamp } : {}),
      ...(quoted ? { quotes: quoted.quotes.map(({ role, text, annotation }) => ({ role, text, ...(annotation ? { annotation } : {}) })) } : {}),
      ...(tools ? { parts } : {}), ...(images.length ? { images } : {}), ...(outputs.length ? { outputs } : {}) };
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (page.messages.length >= 16 || bytes > 120 * 1024) {
      if (cursor) page.older = cursor(position + 1);
      break;
    }
    page.messages.push(entry);
  }
  page.messages.reverse();
  return page;
}
