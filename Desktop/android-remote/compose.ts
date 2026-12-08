import { emptyLaunch, type LaunchMode, type LaunchState } from '../src/launch-state';
import { MAX_ANNOTATION_LENGTH, MAX_QUOTES, type ChatQuote } from '../src/chat-quotes';
import type { ModelSelection, PermissionPreset } from '../src/contracts';
import type { WebRemoteMobileCompose } from '../src/web-remote';

export type Draft = {
  text: string;
  quotes: ChatQuote[];
  launch: LaunchState;
  basePlan?: boolean;
  permission: PermissionPreset;
  beforeFullAccess?: Exclude<PermissionPreset, 'full-access'>;
  model?: ModelSelection;
  receipt?: string;
  notice?: string;
};

export const blankDraft = (): Draft => ({ text: '', quotes: [], launch: emptyLaunch(), permission: 'ask' });

export function syncDraftPlan(draft: Draft, plan: boolean, changed: string): Partial<Draft> {
  if (draft.basePlan === plan) return {};
  return {
    basePlan: plan,
    launch: plan ? { ...emptyLaunch(), plan: true, planArmed: true } : emptyLaunch(),
    ...(draft.basePlan !== undefined ? { notice: changed } : {}),
  };
}

export function nextLaunch(state: LaunchState, mode: LaunchMode, value: boolean): LaunchState {
  if (!value) {
    if (mode === 'plan') return { ...state, plan: false, planArmed: false };
    if (mode === 'goal') return { ...state, goalArmed: false };
    if (mode === 'ultracode') return { ...state, ultracodeArmed: false };
    return { ...state, reviewArmed: false };
  }
  return {
    ...state,
    plan: mode === 'plan' || mode === 'ultracode' && state.plan,
    planArmed: mode === 'plan' || mode === 'ultracode' && state.planArmed,
    goalArmed: mode === 'goal' || mode === 'ultracode' && state.goalArmed,
    ultracodeArmed: mode !== 'review' && (mode === 'ultracode' || Boolean(state.ultracodeArmed)),
    reviewArmed: mode === 'review',
  };
}

const encoder = new TextEncoder();
const unsafeText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u;
export function messageAllowed(text: string) {
  return !!text.trim() && encoder.encode(text).length <= 4096 && !unsafeText.test(text)
    && !/^(?:\/|!|(?:ultracode|ultraloop):)/iu.test(text.trimStart());
}

export function quotePayload(quotes: ChatQuote[]) {
  return quotes.map(({ role, markdown, annotation }) => ({
    role, text: markdown, ...(annotation?.trim() ? { annotation: annotation.trim() } : {}),
  }));
}

export function quotesAllowed(quotes: ChatQuote[]) {
  const values = quotePayload(quotes);
  const all = values.flatMap(quote => quote.annotation ? [quote.text, quote.annotation] : [quote.text]).join('\n');
  return quotes.length <= MAX_QUOTES && values.every(quote => !!quote.text.trim() && (quote.annotation?.length ?? 0) <= MAX_ANNOTATION_LENGTH)
    && !unsafeText.test(all) && encoder.encode(all).length <= 8192;
}

export function composeOptions(draft: Draft, permission: PermissionPreset, plan: boolean): WebRemoteMobileCompose {
  const { launch, quotes, model } = draft;
  return {
    permission,
    expectedPlan: plan,
    ...(model ? { model: { provider: model.model.provider, id: model.model.id,
      ...(model.thinkingLevel !== undefined ? { thinkingLevel: model.thinkingLevel } : {}) } } : {}),
    ...(launch.plan ? { mode: 'plan' } : launch.goalArmed ? { mode: 'goal' } : {}),
    ...(launch.ultracodeArmed ? { ultracode: true } : {}),
    ...(launch.reviewArmed ? { review: true } : {}),
    ...(quotes.length ? { quotes: quotePayload(quotes) } : {}),
  };
}
