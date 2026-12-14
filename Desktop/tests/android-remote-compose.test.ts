import assert from 'node:assert/strict';
import test from 'node:test';
import { blankDraft, composeOptions, messageAllowed, nextLaunch, quotesAllowed, syncDraftPlan } from '../android-remote/compose';
import { mergeRemoteTail } from '../android-remote/reader';
import { parseMobileCompose } from '../electron/web-remote-compose';
import type { ChatQuote } from '../src/chat-quotes';
import type { WebRemoteMessage } from '../src/web-remote';

const quote: ChatQuote = {
  id: 'quote', messageIndex: 2, entryId: 'local-entry', role: 'assistant',
  text: 'One\nTwo', markdown: 'One\n- Two', startOffset: 3, endOffset: 10, annotation: '  Check this.\nThen test.  ',
};

test('launch choices stay pending until the observed Desktop Plan state changes', () => {
  let draft = { ...blankDraft(), text: 'Keep editing', quotes: [quote] };
  draft = { ...draft, ...syncDraftPlan(draft, false, 'Changed') };
  draft.launch = nextLaunch(nextLaunch(draft.launch, 'goal', true), 'ultracode', true);
  assert.deepEqual(syncDraftPlan(draft, false, 'Changed'), {});
  assert.deepEqual(composeOptions(draft, 'ask', false), {
    permission: 'ask', expectedPlan: false, mode: 'goal', ultracode: true,
    quotes: [{ role: 'assistant', text: 'One\n- Two', annotation: 'Check this.\nThen test.' }],
  });
  const changed = { ...draft, ...syncDraftPlan(draft, true, 'Changed') };
  assert.equal(changed.notice, 'Changed');
  assert.equal(changed.text, draft.text);
  assert.equal(changed.quotes, draft.quotes);
  assert.equal(changed.launch.goalArmed, false);
  assert.equal(Boolean(changed.launch.ultracodeArmed), false);
  assert.equal(composeOptions(changed, 'ask', true).mode, 'plan');
  changed.launch = nextLaunch(changed.launch, 'review', true);
  assert.deepEqual(composeOptions(changed, 'ask', true), {
    permission: 'ask', expectedPlan: true, review: true,
    quotes: [{ role: 'assistant', text: 'One\n- Two', annotation: 'Check this.\nThen test.' }],
  });
});

test('mobile quote annotations cross the host parser without carrying any renderer identity', () => {
  const draft = { ...blankDraft(), quotes: [quote] };
  const options = composeOptions(draft, 'approve-for-me', false);
  assert.deepEqual(parseMobileCompose(options), options);
  const cjk = '\u6211';
  const atLimit = { ...quote, markdown: 'a', annotation: cjk.repeat(2730) };
  assert.equal(quotesAllowed([atLimit]), true);
  assert.equal(quotesAllowed([{ ...atLimit, annotation: atLimit.annotation + cjk }]), false);
  assert.equal(quotesAllowed(Array(9).fill(quote)), false);
  assert.equal(quotesAllowed([{ ...quote, annotation: 'bad \u202e' }]), false);
  assert.equal(messageAllowed(cjk.repeat(1365)), true);
  assert.equal(messageAllowed(cjk.repeat(1366)), false);
  assert.equal(messageAllowed(' /plan'), false);
});

test('Full Access is carried as an explicit tier instead of falling back to Ask', () => {
  const options = composeOptions(blankDraft(), 'full-access', false);
  assert.deepEqual(options, { permission: 'full-access', expectedPlan: false });
  assert.deepEqual(parseMobileCompose(options), options);
  assert.equal(parseMobileCompose({ ...options, choice: 'remember' }), undefined, 'a send cannot carry its own acknowledgment');
});

test('only an explicit model choice crosses the bridge, without catalog metadata', () => {
  const draft = blankDraft();
  assert.equal(composeOptions(draft, 'ask', false).model, undefined);
  const model = { provider: 'fixture', id: 'model-b', name: 'Model B', thinkingLevels: ['low', 'high'], contextWindow: 32000 };
  const options = composeOptions({ ...draft, model: { model, thinkingLevel: 'high' } }, 'ask', false);
  assert.deepEqual(options.model, { provider: 'fixture', id: 'model-b', thinkingLevel: 'high' });
  assert.deepEqual(parseMobileCompose(options), options);
  const serviceDefault = composeOptions({ ...draft, model: { model } }, 'ask', false);
  assert.deepEqual(serviceDefault.model, { provider: 'fixture', id: 'model-b' });
  assert.deepEqual(parseMobileCompose(serviceDefault), serviceDefault);
  for (const bad of [null, { ...options.model, apiKey: 'no' }, { ...options.model, thinkingLevel: 'unknown' },
    { ...options.model, id: 'bad\u202e' }, { ...options.model, provider: ' ' }])
    assert.equal(parseMobileCompose({ ...options, model: bad }), undefined);
});

test('a live tail keeps paged-in history and old rows unless the histories diverge', () => {
  const message = (position: number, text: string): WebRemoteMessage => ({ position, role: 'assistant', text, truncated: false });
  const older = message(2, 'Earlier conversation');
  const settled = message(9, 'Settled');
  const partial = message(10, 'Almost');
  const prior = { older: 'previous-page', messages: [older, settled, partial] };
  const polished = message(10, 'Almost done');
  const live = { older: 'new-tail', messages: [{ ...settled }, polished] };
  const merged = mergeRemoteTail(prior, live);
  assert.deepEqual(merged, { older: 'previous-page', messages: [older, settled, polished] });
  assert.equal(merged.messages[1], settled);
  assert.equal(mergeRemoteTail(merged, live), merged);
  const replaced = message(9, 'Different message');
  assert.deepEqual(mergeRemoteTail(prior, { messages: [replaced] }).messages, [replaced]);
});
