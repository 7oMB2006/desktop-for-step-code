import type { Message } from './contracts';

export function recordedSkills(message: Message) {
  if (message.role !== 'user' || message.display === false || !Array.isArray(message.skills)
    || !message.skills.length || message.skills.length > 5) return [];
  const text = typeof message.content === 'string' ? message.content : message.content.find(block => block.type === 'text')?.text;
  if (!text) return [];
  const result: { name: string; body: string }[] = [];
  let offset = 0;
  for (const span of message.skills) {
    if (!span || typeof span.name !== 'string' || typeof span.location !== 'string'
      || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.end < span.start
      || text.slice(offset, span.start) !== `<skill name="${span.name}" location="${span.location}">\n`
      || !text.startsWith('\n</skill>', span.end)) return [];
    result.push({ name: span.name, body: text.slice(span.start, span.end) });
    offset = span.end + '\n</skill>\n\n'.length;
  }
  return result;
}

// Only runtime-recorded expansion metadata can replace a visible user input.
export function originalTemplateInput(message: Message): string | undefined {
  const input = message.desktopInput;
  return message.role === 'user' && input?.version === 1 && typeof input.text === 'string'
    && input.text.startsWith('/') && input.text.length <= 128 * 1024 ? input.text : undefined;
}

export function submittedInputContent(message: Message): Message['content'] {
  const original = originalTemplateInput(message);
  return original === undefined ? message.content : original;
}
