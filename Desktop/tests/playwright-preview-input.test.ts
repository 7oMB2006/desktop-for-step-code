import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

// Node's Electron package has no named ESM exports outside the desktop process.
const { previewInput, previewRequest }: typeof import('../electron/playwright-preview') =
  createRequire(import.meta.url)('../electron/playwright-preview.ts');

const padded = { key: '', level: 'error', ref: '', text: '', url: '', values: [''] };
const parse = (operation: string, args = {}) => previewInput({ action: 'playwright-preview', operation, ...args });

test('preview routing ignores only an empty child target and keeps child authority separate', () => {
  const route = (operation: string, args = {}) =>
    previewRequest({ action: 'playwright-preview', operation, ...padded, childId: '', ...args });
  const parent = route('snapshot');
  assert.equal(parent.childId, undefined);
  assert.deepEqual(previewInput(parent.request), { action: 'snapshot' });
  assert.equal(route('snapshot', { childId: 'child' }).childId, 'child');
  assert.equal(route('list_children').request.operation, 'list_children');
  for (const extra of [{ childId: 'child' }, { childId: null }, { lane: '' }, { previewRun: '' }, { unknown: '' }, { url: 'private' }])
    assert.throws(() => route('list_children', extra), /Unexpected Playwright arguments/);
});

test('built-in browser discards only unused model placeholders', () => {
  for (const action of ['attach', 'snapshot', 'screenshot', 'show', 'network', 'stop'])
    assert.deepEqual(parse(action, padded), { action });
  const url = 'http://127.0.0.1:5173/';
  assert.deepEqual(parse('start', { ...padded, url }), { action: 'start', url });
  assert.deepEqual(parse('console', { ...padded, level: 'warning' }), { action: 'console', level: 'warning' });
  assert.deepEqual(parse('type', { ...padded, ref: 'e1' }), { action: 'type', ref: 'e1', text: '' });
  assert.deepEqual(parse('select', { ...padded, ref: 'e2', values: ['one'] }),
    { action: 'select', ref: 'e2', values: ['one'] });
});

test('unexpected arguments are rejected with guidance and no echoed payload', () => {
  for (const extra of [{ url: 'private' }, { ref: 'e1' }, { key: 'Enter' }, { text: 'private' },
    { level: 'info' }, { values: ['private'] }, { values: ['', ''] }, { unknown: '' }, { childId: '' }])
    assert.throws(() => parse('snapshot', extra), { message: 'Unexpected Playwright arguments for snapshot. Send only operation.' });
  assert.throws(() => parse('unknown', padded), /Invalid Playwright operation/);
});

test('placeholders cannot replace required targets or bypass validation', () => {
  for (const action of ['start', 'navigate', 'click', 'press', 'type', 'select'])
    assert.throws(() => parse(action, padded), /Invalid or missing/);
  assert.throws(() => parse('type', { ref: 'e1' }), /missing Playwright text/);
  assert.throws(() => parse('select', { ref: 'e1', values: [] }), /select options/);
  assert.throws(() => parse('console', { level: 'debug' }), /console level/);
});
