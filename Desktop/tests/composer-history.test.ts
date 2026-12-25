import test from 'node:test';
import assert from 'node:assert/strict';
import { composerHistory } from '../src/composer-history';
import { quotePrompt } from '../src/chat-quotes';

test('recall uses visible user prompts, coalesces repeats and restores the original draft once', () => {
  const history = composerHistory([
    { role: 'user', content: 'expanded', desktopInput: { version: 1, text: '/original' } },
    { role: 'user', content: 'hidden', display: false },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: [{ type: 'image' }] },
    { role: 'user', content: 'ultracode:\n\none\ntwo' },
    { role: 'user', content: 'one\ntwo' },
  ], ' draft ', 3);
  assert.equal(history.move(1), undefined);
  assert.equal(history.move(-1)?.text, 'one\ntwo');
  assert.equal(history.move(-1)?.text, '/original');
  assert.equal(history.move(-1), undefined);
  assert.equal(history.move(1)?.text, 'one\ntwo');
  assert.deepEqual(history.move(1), { text: ' draft ', caret: 3, restored: true });
  assert.equal(history.move(1), undefined);
});

test('recall excludes attached file metadata, quote context and empty prompts', () => {
  const quote = { role: 'assistant' as const, id: '1', text: 'old', markdown: 'old', messageIndex: 1, startOffset: 0, endOffset: 3 };
  const files = 'The user attached these local file paths. They are not parsed model inputs. Use tools under the current permissions to read them if needed; do not assume Word/PPT can be parsed directly:\n- "/tmp/test.txt" ("test.txt")';
  const history = composerHistory([
    { role: 'user', content: `${quotePrompt('my words', [quote], 'en')}\n\n${files}` },
    { role: 'user', content: files },
    { role: 'user', content: quotePrompt('', [quote], 'zh') },
  ], '', 0);
  assert.equal(history.move(-1)?.text, 'my words');
  assert.equal(history.move(-1), undefined);
  assert.equal(composerHistory([], '', 0).move(-1), undefined);
});
