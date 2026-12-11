import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';

const assets = new URL('../src/assets/providers/', import.meta.url).href;
const { draggedEffortIndex, effortColorForIndex, effortLabel, ModelEffortPicker, wheeledEffortIndex } = await (async () => {
  const hook = registerHooks({ load(url, context, next) {
    if (!url.startsWith(assets) || !url.endsWith('.svg')) return next(url, context);
    const asset = `data:image/svg+xml;base64,${readFileSync(new URL(url)).toString('base64')}`;
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(asset)}` };
  } });
  try { return await import('../src/ModelEffortPicker'); }
  finally { hook.deregister(); }
})();
const renderPicker = (options: Partial<Parameters<typeof ModelEffortPicker>[0]>) =>
  parseHTML(renderToStaticMarkup(createElement(ModelEffortPicker, { language: 'en', models: [], levels: [],
    disabled: false, onModel: async () => {}, onEffort: async () => {}, ...options }))).document;

test('an ongoing lookup has the same neutral model label as a completed unknown lookup', () => {
  for (const language of ['zh', 'en'] as const) {
    for (const [failed, loading] of [[false, true], [false, false], [true, true]]) {
      const root = renderPicker({ language, preview: { failed, loading } }).querySelector('.model-effort')!;
      assert.ok(root.querySelector('button[disabled]'));
      assert.equal(root.textContent, language === 'zh' ? failed ? '模型未就绪' : '模型待确认'
        : failed ? 'Model unavailable' : 'Model not confirmed');
      assert.equal(root.getAttribute('data-selection'), failed ? 'unavailable' : loading ? 'reading' : 'unconfirmed');
      assert.equal(root.querySelector('.model-effort-loading-icon'), null);
      assert.equal(root.querySelector('.model-effort-level, .model-effort-popover'), null);
    }
  }
});

test('persisted model and effort display independently of connection or composer readiness', () => {
  const model = { id: 'target', provider: 'desktop-custom-target' };
  for (const [selection, name, level] of [
    [{ model, modelName: 'Target', sessionId: 'b' }, 'Target', undefined],
    [{ model, thinkingLevel: 'high', sessionId: 'b' }, 'Model not confirmed', 'high'],
    [{ model, modelName: 'Target', thinkingLevel: 'low', sessionId: 'b' }, 'Target', 'low'],
  ] as const) {
    const document = renderPicker({ preview: { selection }, level: 'max' });
    assert.equal(document.querySelector('.model-effort-name')?.textContent, name);
    assert.equal(document.querySelector('.model-effort-name')?.getAttribute('title'), name);
    assert.equal(document.querySelector('.model-effort-level')?.textContent, level);
    assert.equal(document.querySelector('.model-effort-loading-icon'), null);
  }
});

test('a configured public model name can be identical to its ID', () => {
  const model = { id: 'gpt-6.2-sol', provider: 'desktop-custom-target', name: 'gpt-6.2-sol' };
  const name = renderPicker({ model }).querySelector('.model-effort-name');
  assert.equal(name?.textContent, 'gpt-6.2-sol');
  assert.equal(name?.getAttribute('title'), 'gpt-6.2-sol');
});

test('read-only presentation matches a service-controlled model without inventing its effort', () => {
  const model = { id: 'gpt-6.2-sol', provider: 'desktop-custom-target', name: 'gpt-6.2-sol', thinkingServiceDefault: true };
  const live = renderPicker({ model, level: 'low' }).querySelector('.model-effort-trigger');
  const saved = renderPicker({ preview: { selection: { sessionId: 'b', model, modelName: model.name,
    thinkingLevel: 'low', thinkingServiceDefault: true } } }).querySelector('.model-effort-trigger');
  assert.equal(live?.textContent, 'gpt-6.2-solService default');
  assert.equal(saved?.textContent, live?.textContent);
});

test('the trigger uses the exact connection and does not substitute a same-ID model from another provider', () => {
  const model = { id: 'gpt-6.2-sol', provider: 'desktop-custom-target', name: 'desktop-custom-target/gpt-6.2-sol' };
  const other = { ...model, provider: 'desktop-custom-other', name: 'Other connection GPT' };
  const named = { ...model, name: 'Target GPT' };
  assert.equal(renderPicker({ model, models: [other, named] }).querySelector('.model-effort-name')?.textContent, 'Target GPT');
  const unknown = renderPicker({ model, models: [other] }).querySelector('.model-effort-name');
  assert.equal(unknown?.textContent, 'Model not confirmed');
  assert.equal(unknown?.getAttribute('title'), 'Model not confirmed');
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
