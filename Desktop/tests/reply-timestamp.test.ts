import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { ConversationMessages, MessageActions } = await (async () => {
  const providers = new URL('../src/assets/providers/', import.meta.url).href;
  const hook = registerHooks({ load(url, context, next) {
    if (url.startsWith(providers) && /\.(svg|png)$/u.test(url)) {
      const mime = url.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
      const asset = `data:${mime};base64,${readFileSync(new URL(url)).toString('base64')}`;
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(asset)}` };
    }
    if (!url.endsWith('.css')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: 'export {}' };
  } });
  try { return await import('../src/ConversationMessages'); }
  finally { hook.deregister(); }
})();

const noop = () => {};
const stamp = (year: number, month: number, day: number, hours: number, minutes: number) =>
  +new Date(year, month - 1, day, hours, minutes);

function renderConversation(timestamp: number, language: 'zh' | 'en', busy = false) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  try {
    return parseHTML(renderToStaticMarkup(createElement(ConversationMessages, {
      language, busy, canEdit: false, openImage: noop, edit: async () => {}, onError: noop, branch: noop, onOpenSubagent: noop,
      messages: [{ role: 'user', content: 'Question', timestamp },
        { role: 'assistant', content: 'Answer', timestamp, stopReason: 'stop' }],
    }))).document;
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

const cases = [
  ['today', stamp(2026, 12, 16, 23, 50), stamp(2026, 12, 16, 23, 32), '23:32', '23:32', '23:32'],
  ['yesterday beyond 24 hours', stamp(2026, 12, 16, 23, 50), stamp(2026, 12, 15, 23, 32), '昨天 23:32', 'Yesterday 23:32', '23:32'],
  ['earlier this year', stamp(2026, 12, 16, 23, 50), stamp(2026, 12, 14, 23, 32), '12月14日 23:32', '14 Dec 23:32', '23:32'],
  ['earlier year', stamp(2026, 12, 16, 23, 50), stamp(2025, 12, 14, 23, 32), '2025年12月14日 23:32', '14 Dec 2025 23:32', '23:32'],
  ['previous evening at midnight', stamp(2026, 12, 16, 0, 0), stamp(2026, 12, 15, 23, 59), '昨天 23:59', 'Yesterday 23:59', '23:59'],
  ['local midnight belongs to today', stamp(2026, 12, 16, 0, 1), stamp(2026, 12, 16, 0, 0), '00:00', '00:00', '00:00'],
  ['December 31 on January 1', stamp(2026, 1, 1, 0, 0), stamp(2025, 12, 31, 23, 32), '昨天 23:32', 'Yesterday 23:32', '23:32'],
] as const;

for (const [name, now, timestamp, zh, en, clock] of cases) {
  test(`completed reply timestamp: ${name}`, t => {
    t.mock.timers.enable({ apis: ['Date'], now });
    for (const [language, expected] of [['zh', zh], ['en', en]] as const) {
      const document = renderConversation(timestamp, language);
      const user = document.querySelector('.user-actions time');
      const reply = document.querySelector('.assistant-actions time');
      assert.equal(user?.textContent, clock);
      assert.equal(reply?.textContent, expected);
      for (const time of [user, reply]) assert.equal(time?.getAttribute('dateTime'), new Date(timestamp).toISOString());
    }
  });
}

test('streaming replies have no footer and standalone side-answer actions keep the clock only', t => {
  t.mock.timers.enable({ apis: ['Date'], now: stamp(2026, 12, 16, 23, 50) });
  const timestamp = stamp(2025, 12, 14, 23, 32);
  assert.equal(renderConversation(timestamp, 'zh', true).querySelector('.assistant-actions time'), null);
  const { document } = parseHTML(renderToStaticMarkup(createElement(MessageActions, {
    text: 'Side answer', language: 'zh', timestamp, onError: noop,
  })));
  assert.equal(document.querySelector('time')?.textContent, '23:32');
});
