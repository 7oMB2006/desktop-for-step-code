import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allSessionLabels, changeSessionLabel, EMPTY_SESSION_LABELS, forgetSessionLabels, normalizeSessionLabels,
  sessionLabelIds, sshLabelKey, sshLabelState, visibleSessionLabel, type SessionLabelState,
} from '../src/session-labels';

const toggle = (state: SessionLabelState, id: string) => changeSessionLabel(state, 'test-session', { type: 'toggle', id }, () => 'unused').state;

test('SSH assignments share custom and recent labels without aliasing local or other remote sessions', () => {
  const target = { hostId: '11111111-1111-1111-1111-111111111111', projectId: 'a'.repeat(32), sessionId: 'test-session' };
  const other = { ...target, hostId: '22222222-2222-2222-2222-222222222222' };
  const key = sshLabelKey(target);
  const local = changeSessionLabel(EMPTY_SESSION_LABELS, key, { type: 'toggle', id: 'decision' }, () => '').state;
  const { id, state } = changeSessionLabel(local, target, { type: 'create', name: 'Check SSH', emoji: '' }, () => 'example');
  const next = changeSessionLabel(state, other, { type: 'toggle', id: 'status-red' }, () => '').state;
  const restored = normalizeSessionLabels(JSON.parse(JSON.stringify(toggle(next, id))));
  assert.deepEqual(sessionLabelIds(restored, key), ['decision']);
  assert.deepEqual(sessionLabelIds(restored, 'test-session'), [id]);
  assert.deepEqual(sessionLabelIds(sshLabelState(restored), key), [id]);
  assert.deepEqual(sessionLabelIds(sshLabelState(restored), sshLabelKey(other)), ['status-red']);
  assert.equal(sessionLabelIds(sshLabelState(restored), sshLabelKey({ ...target, projectId: 'b'.repeat(32) })), undefined);
  assert.equal(restored.recent[0], id);
  assert.equal(restored.custom[0].zh, 'Check SSH');
});

test('SSH label keys round-trip long IDs and reject malformed targets on write and restart', () => {
  const target = { hostId: '11111111-1111-1111-1111-111111111111', projectId: 'a'.repeat(32), sessionId: '"\\'.repeat(64) };
  const action = { type: 'toggle', id: 'resume' };
  const { state } = changeSessionLabel(EMPTY_SESSION_LABELS, target, action, () => '');
  for (const bad of [{ ...target, hostId: 'bad' }, { ...target, projectId: 'bad' }, { ...target, sessionId: 'x'.repeat(129) }]) {
    assert.throws(() => changeSessionLabel(state, bad, action, () => ''), /session-label:invalid/);
    state.bySshSession![sshLabelKey(bad)] = ['decision'];
  }
  const restored = normalizeSessionLabels(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(Object.keys(restored.bySshSession!), [sshLabelKey(target)]);
  assert.deepEqual(sessionLabelIds(sshLabelState(restored), sshLabelKey(target)), ['resume']);
});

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
