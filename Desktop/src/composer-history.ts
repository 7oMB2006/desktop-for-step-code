import type { Message } from './contracts';
import { isUserMessage } from './user-message';
import { messageText } from './conversation-presentation';
import { attachmentPresentation } from './attachment-references';
import { quotePresentation } from './chat-quotes';

// Freeze the visible prompts on the first Up so streaming updates cannot move the cursor.
export function composerHistory(messages: Message[], draft: string, caret: number) {
  const entries: string[] = [];
  for (const message of messages) {
    if (!isUserMessage(message)) continue;
    const text = messageText(message);
    const body = attachmentPresentation(text)?.draft ?? text;
    const prompt = quotePresentation(body)?.draft ?? body;
    if (prompt.trim() && prompt !== entries.at(-1)) entries.push(prompt);
  }
  let index = entries.length;
  return {
    move(direction: -1 | 1) {
      const next = index + direction;
      if (next < 0 || next > entries.length) return;
      index = next;
      return index === entries.length
        ? { text: draft, caret, restored: true }
        : { text: entries[index], caret: entries[index].length, restored: false };
    },
  };
}
