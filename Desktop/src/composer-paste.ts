import { MAX_PROMPT_LENGTH, quotePrompt, type ChatQuote } from './chat-quotes';

export function pasteExceedsPromptLimit(text: string, start: number, end: number, original: string,
  quotes: readonly ChatQuote[], language: 'zh' | 'en') {
  const normalized = original.replace(/\r\n?/g, '\n');
  if (text.length - (end - start) + normalized.length > MAX_PROMPT_LENGTH) return true;
  return quotes.length > 0
    && quotePrompt(text.slice(0, start) + normalized + text.slice(end), quotes, language).length > MAX_PROMPT_LENGTH;
}

export function savePasteOriginal(original: string, name: string) {
  const url = URL.createObjectURL(new Blob([original], { type: 'text/plain;charset=utf-8' }));
  const download = document.createElement('a');
  download.href = url;
  download.download = name;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
