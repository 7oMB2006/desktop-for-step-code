import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explicitSessionSelection } from '../electron/session-selection-preview';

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
