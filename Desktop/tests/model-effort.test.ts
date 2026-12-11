import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';

const assets = new URL('../src/assets/providers/', import.meta.url).href;
const { draggedEffortIndex, effortColorForIndex, effortLabel, ModelEffortPlaceholder, wheeledEffortIndex } = await (async () => {
  const hook = registerHooks({ load(url, context, next) {
    if (!url.startsWith(assets) || !url.endsWith('.svg')) return next(url, context);
    const asset = `data:image/svg+xml;base64,${readFileSync(new URL(url)).toString('base64')}`;
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(asset)}` };
  } });
  try { return await import('../src/ModelEffortPicker'); }
  finally { hook.deregister(); }
})();

test('only an in-flight local lookup spins; an unknown or failed model remains unconfirmed', () => {
  for (const language of ['zh', 'en'] as const) {
    for (const [failed, loading] of [[false, true], [false, false], [true, true]]) {
      const { document } = parseHTML(renderToStaticMarkup(createElement(ModelEffortPlaceholder, { language, failed, loading })));
      const root = document.querySelector('.model-effort-placeholder')!;
      assert.ok(root.querySelector('button[disabled]'));
      assert.equal(root.textContent, language === 'zh' ? failed ? '模型未就绪' : loading ? '正在读取模型' : '模型待确认'
        : failed ? 'Model unavailable' : loading ? 'Reading saved model' : 'Model not confirmed');
      assert.equal(root.querySelector('.model-effort-loading-icon') !== null, loading && !failed);
      assert.equal(root.querySelector('.model-effort-level, .model-effort-popover'), null);
    }
  }
});

test('persisted model and effort display independently of connection or composer readiness', () => {
  const model = { id: 'target', name: 'Target', provider: 'fixture' };
  for (const [selection, text] of [
    [{ model, sessionId: 'b' }, 'fixture / Target'],
    [{ thinkingLevel: 'high', sessionId: 'b' }, 'Model not confirmed · high'],
    [{ model, thinkingLevel: 'low', sessionId: 'b' }, 'fixture / Target · low'],
  ] as const) {
    const { document } = parseHTML(renderToStaticMarkup(createElement(ModelEffortPlaceholder, { language: 'en', selection })));
    assert.equal(document.querySelector('.model-effort-placeholder')?.textContent, text);
    assert.equal(document.querySelector('.model-effort-loading-icon'), null);
  }
});

test('localized effort labels preserve every upstream level and unknown values', () => {
  const cases = {
    off: '关闭',
    minimal: '极简',
    low: '轻度',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
  };
  for (const [raw, localized] of Object.entries(cases)) {
    assert.equal(effortLabel(raw, 'zh'), localized);
    assert.equal(effortLabel(raw, 'en'), raw);
  }
  assert.equal(effortLabel('future-level', 'zh'), 'future-level');
  assert.equal(effortLabel('ultra', 'zh'), 'Ultra');
  assert.equal(effortLabel('ultra', 'en'), 'Ultra');
});

test('effort colors are evenly sampled from the gradient for the available levels', () => {
  assert.equal(effortColorForIndex(0, 4), '#FFDC62');
  assert.equal(effortColorForIndex(1, 4), '#FDB3A2');
  assert.equal(effortColorForIndex(2, 4), '#D58FEF');
  assert.equal(effortColorForIndex(3, 4), '#9E72FB');
  assert.equal(effortColorForIndex(1, 3), '#E7A1CF');
  assert.equal(effortColorForIndex(7, 8), '#9E72FB');
});

test('fader resists clicks and sub-threshold drags, then crosses discrete stops', () => {
  assert.equal(draggedEffortIndex(1, 0, 4), 1);
  assert.equal(draggedEffortIndex(1, 0.61, 4), 1);
  assert.equal(draggedEffortIndex(1, 0.62, 4), 2);
  assert.equal(draggedEffortIndex(2, -0.61, 4), 2);
  assert.equal(draggedEffortIndex(2, -0.62, 4), 1);
  assert.equal(draggedEffortIndex(1, 2.1, 4), 3);
  assert.equal(draggedEffortIndex(0, -5, 4), 0);
  assert.equal(draggedEffortIndex(0, 5, 4), 3);
});

test('wheel moves one available level in its direction and stops at the ends', () => {
  assert.equal(wheeledEffortIndex(1, -100, 4), 2);
  assert.equal(wheeledEffortIndex(1, 100, 4), 0);
  assert.equal(wheeledEffortIndex(3, -100, 4), 3);
  assert.equal(wheeledEffortIndex(0, 100, 4), 0);
});
