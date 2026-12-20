// The evaluation runtime appends a synthetic user-role snapshot after the prompt.
export function runtimeContextReminder(message: any): boolean {
  const content = message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(block => block.type === 'text').map(block => block.text).join('\n') : '';
  return message?.role === 'user' && text.startsWith('<system-reminder>\nCurrent runtime context. This snapshot supersedes earlier runtime-context snapshots.');
}
