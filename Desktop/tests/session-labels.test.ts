import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allSessionLabels, changeSessionLabel, EMPTY_SESSION_LABELS, forgetSessionLabels, normalizeSessionLabels,
  sessionLabelIds, visibleSessionLabel, type SessionLabelState,
} from '../src/session-labels';

const toggle = (state: SessionLabelState, id: string) => changeSessionLabel(state, 'test-session', { type: 'toggle', id }, () => 'unused').state;

test('ordinary labels stack and recent labels only change when applied', () => {
  const one = toggle(EMPTY_SESSION_LABELS, 'decision');
  const two = toggle(one, 'reference');
  assert.deepEqual(sessionLabelIds(two, 'test-session'), ['decision', 'reference']);
  assert.deepEqual(two.recent, ['reference', 'decision', 'resume', 'validate', 'feedback']);
  const removed = toggle(two, 'reference');
  assert.deepEqual(sessionLabelIds(removed, 'test-session'), ['decision']);
  assert.deepEqual(removed.recent, two.recent);
  assert.equal(sessionLabelIds(toggle(removed, 'decision'), 'test-session'), undefined);
  assert.deepEqual(EMPTY_SESSION_LABELS.bySession, {});
});

test('manual colors are exclusive, do not disturb ordinary labels and take over the gutter', () => {
  let state = toggle(EMPTY_SESSION_LABELS, 'resume');
  state = toggle(toggle(state, 'status-red'), 'status-yellow');
  assert.deepEqual(sessionLabelIds(state, 'test-session'), ['resume', 'status-yellow']);
  const labels = new Map(allSessionLabels(state).map(label => [label.id, label]));
  assert.equal(visibleSessionLabel(sessionLabelIds(state, 'test-session'), labels)?.id, 'status-yellow');
  state = toggle(state, 'status-yellow');
  assert.equal(visibleSessionLabel(sessionLabelIds(state, 'test-session'), labels)?.id, 'resume');
});

test('custom creation assigns the label, supports no icon and rejects invalid names and icons', () => {
  const create = (state: SessionLabelState, name: string, emoji: string) =>
    changeSessionLabel(state, 'test-session', { type: 'create', name, emoji }, () => 'example');
  const result = create(EMPTY_SESSION_LABELS, '  Release check  ', '');
  assert.equal(result.id, 'custom-example');
  assert.equal(result.state.recent[0], result.id);
  assert.deepEqual(sessionLabelIds(result.state, 'test-session'), [result.id]);
  assert.deepEqual(result.state.custom[0], { id: result.id, zh: 'Release check', en: 'Release check', emoji: '' });
  for (const name of [' ＲＥＬＥＡＳＥ ＣＨＥＣＫ ', '待续', ' red '])
    assert.throws(() => create(result.state, name, ''), /session-label:duplicate/);
  assert.throws(() => create(result.state, 'other', 'abc'), /session-label:name/);
  assert.throws(() => create(result.state, 'a\u202eb', ''), /session-label:name/);
});

test('preferences round-trip, repair malformed assignments and forget only the deleted session', () => {
  const state = normalizeSessionLabels(JSON.parse(`{
    "custom":[{"id":"custom-ok","zh":"My label","en":"spoof","emoji":"⭐"},{"id":"status-red","zh":"spoof","emoji":""}],
    "bySession":{"test-session":["bad","resume","resume","status-green","status-red"],"other":["custom-ok"],"__proto__":["idea"]},
    "recent":["bad","custom-ok","custom-ok"]
  }`));
  assert.deepEqual(state.custom, [{ id: 'custom-ok', zh: 'My label', en: 'My label', emoji: '⭐' }]);
  assert.deepEqual(sessionLabelIds(state, 'test-session'), ['resume', 'status-green']);
  assert.deepEqual(sessionLabelIds(state, '__proto__'), ['idea']);
  assert.equal(sessionLabelIds(state, 'toString'), undefined);
  assert.deepEqual(state.recent, ['custom-ok', 'resume', 'validate', 'feedback', 'idea']);
  assert.deepEqual(normalizeSessionLabels(JSON.parse(JSON.stringify(state))), state);
  const next = forgetSessionLabels(state, 'test-session');
  assert.equal(sessionLabelIds(next, 'test-session'), undefined);
  assert.deepEqual(sessionLabelIds(next, 'other'), ['custom-ok']);
  assert.equal(next?.custom, state.custom);
});
