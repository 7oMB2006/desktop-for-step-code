import test from 'node:test';
import assert from 'node:assert/strict';
import { pasteExceedsPromptLimit } from '../src/composer-paste';
import { MAX_PROMPT_LENGTH, quotePrompt, type ChatQuote } from '../src/chat-quotes';

test('paste limits use the replaced selection, normalized newlines and UTF-16 length', () => {
  const text = 'x'.repeat(MAX_PROMPT_LENGTH);
  assert.equal(pasteExceedsPromptLimit(text, 3, 7, '\r\n\u{1f642}a', [], 'en'), false);
  assert.equal(pasteExceedsPromptLimit(text, 3, 6, '\r\n\u{1f642}a', [], 'en'), true);
  assert.equal(pasteExceedsPromptLimit(text, 0, text.length, 'short', [], 'en'), false);
  assert.equal(pasteExceedsPromptLimit('', 0, 0, 'x'.repeat(MAX_PROMPT_LENGTH + 1), [], 'en'), true);
});

test('paste limits use the exact serialized quote and annotation overhead', () => {
  const quotes: ChatQuote[] = [{ id: 'q', messageIndex: 0, role: 'assistant', text: 'quote', markdown: 'one\ntwo',
    startOffset: 0, endOffset: 5, annotation: 'annotation\nsecond line' }];
  for (const language of ['zh', 'en'] as const) {
    const limit = MAX_PROMPT_LENGTH - (quotePrompt('x', quotes, language).length - 1);
    const text = 'x'.repeat(limit - 1);
    assert.equal(pasteExceedsPromptLimit(text, 0, 0, 'a', quotes, language), false);
    assert.equal(pasteExceedsPromptLimit(text, 0, 0, '\u{1f642}', quotes, language), true);
  }
});
