import assert from 'node:assert/strict';
import { mkdtemp, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { explicitSessionSelection, readSessionSelection } from '../electron/session-selection-preview';

const select = (...entries: object[]) => explicitSessionSelection(entries.map(entry => JSON.stringify(entry)), 'target');
test('projects explicit saved model and effort from the target leaf, not from an answer or another branch', () => {
  assert.deepEqual(select(
    { type: 'model_change', id: 'root', parentId: null, provider: 'fixture', modelId: 'model-a' },
    { type: 'model_change', id: 'unrelated', parentId: 'root', provider: 'other', modelId: 'never' },
    { type: 'thinking_level_change', id: 'level', parentId: 'root', thinkingLevel: 'high' },
    { type: 'message', id: 'leaf', parentId: 'level', message: { role: 'assistant', provider: 'old', model: 'old' } },
  ), { sessionId: 'target', model: { id: 'model-a', name: 'model-a', provider: 'fixture' }, thinkingLevel: 'high' });
});

test('missing ancestors, malformed branches and an unrelated reply never invent a model', () => {
  assert.deepEqual(select({ type: 'message', id: 'leaf', parentId: 'outside',
    message: { role: 'assistant', model: 'last answer', provider: 'unrelated' } }), { sessionId: 'target' });
  assert.deepEqual(select({ type: 'model_change', id: 'cycle', parentId: 'cycle', modelId: 'a', provider: 'p' }), { sessionId: 'target' });
});

test('managed long histories recover earlier choices without crossing branches or documents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-selection-'));
  const { rm } = await import('node:fs/promises');
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'long.jsonl');
  const contents = [
    { type: 'session', id: 'target', version: 3 },
    { type: 'model_change', id: 'model', parentId: null, provider: 'fixture', modelId: 'model-a' },
    { type: 'thinking_level_change', id: 'effort', parentId: 'model', thinkingLevel: 'high' },
    { type: 'message', id: 'long', parentId: 'effort', message: { role: 'assistant', model: 'reply-model', content: 'x'.repeat(256 * 1024) + '🧪' } },
    { type: 'model_change', id: 'other', parentId: 'effort', provider: 'wrong', modelId: 'wrong' },
    { type: 'thinking_level_change', id: 'other-effort', parentId: 'other', thinkingLevel: 'max' },
    { type: 'session_info', id: 'leaf', parentId: 'long', name: 'Target' },
  ].map(entry => JSON.stringify(entry)).join('\r\n');
  await writeFile(path, contents);
  const owner = new AbortController();
  const target = readSessionSelection(root, path, 'target', owner.signal);
  const next = readSessionSelection(root, path, 'different', owner.signal);
  assert.deepEqual(await next, { sessionId: 'different' });
  assert.deepEqual(await target, { sessionId: 'target', model: { id: 'model-a', name: 'model-a', provider: 'fixture' }, thinkingLevel: 'high' });
  const detached = new AbortController();
  const cancelled = readSessionSelection(root, path, 'target', detached.signal);
  detached.abort();
  assert.deepEqual(await cancelled, { sessionId: 'target' });
  await truncate(path, 65 * 1024 * 1024);
  assert.deepEqual(await readSessionSelection(root, path, 'target', owner.signal), { sessionId: 'target' });
});

test('a saved effort or model can be shown without inferring the missing setting', () => {
  assert.deepEqual(select({ type: 'thinking_level_change', id: 'level', parentId: null, thinkingLevel: 'off' }),
    { sessionId: 'target', thinkingLevel: 'off' });
  assert.deepEqual(select({ type: 'model_change', id: 'model', parentId: null, modelId: 'a', provider: 'p' }),
    { sessionId: 'target', model: { id: 'a', name: 'a', provider: 'p' } });
});
