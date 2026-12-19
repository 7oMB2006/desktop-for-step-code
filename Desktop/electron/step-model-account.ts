import type { SessionRuntime } from './session-runtimes';
import { isStepPreview, STEP_VISUAL_MODELS, type StepHostRoute } from '../src/step-host-catalog';

export type StepAccount = {
  key: string; endpoint: string; expires: number;
  channel: 'plan' | 'api'; region: 'cn' | 'global';
};
export type StepModelAccount = StepAccount & { model: string; sessionId: string; video: boolean };
export class StepModelAccountError extends Error {}

export function stepHostRoute(account: Pick<StepAccount, 'channel' | 'region'>): StepHostRoute {
  return { channel: account.channel, region: account.region === 'global' ? 'oversea' : 'cn' };
}
// Account credentials stay in main. These four routes must never fall back to one another.
export function stepModelAccount(auth: Record<string, unknown>, worker: SessionRuntime,
  changing = false, now = Date.now()): StepModelAccount {
  const model = worker.state?.model;
  if (changing || worker.status !== 'connected' || worker.stopping || !worker.state?.sessionId || !model)
    throw new StepModelAccountError('DFSC account or session is not ready');
  if (model.provider !== 'step')
    throw new StepModelAccountError('Follow DFSC currently supports official Step accounts only; choose independent mode for another provider');
  const account = stepAccount(auth, changing, now);
  if (account.channel === 'plan' && isStepPreview(model)) throw new StepModelAccountError('Step 5 Preview is retired on Step Plan; select an available model');
  return {
    ...account, model: model.id, sessionId: worker.state.sessionId,
    video: STEP_VISUAL_MODELS.includes(model.id) || Boolean(model.input?.includes('video')),
  };
}

// Native dictation can use the applied account before a conversation worker exists.
export function stepAccount(auth: Record<string, unknown>, changing = false, now = Date.now()): StepAccount {
  if (changing) throw new StepModelAccountError('DFSC account is changing');
  const credential = auth.step as Record<string, unknown> | undefined;
  if (!credential || credential.type !== 'oauth' || typeof credential.access !== 'string' || !credential.access.trim())
    throw new StepModelAccountError('Sign in to an official Step account in DFSC first');
  const profile = credential.profile === 'step' ? 'step_plan' : credential.profile;
  if (!['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea'].includes(String(profile)))
    throw new StepModelAccountError('The active DFSC account has no supported billing profile');
  if (typeof credential.expires !== 'number' || !Number.isFinite(credential.expires) || credential.expires <= now + 1000)
    throw new StepModelAccountError('DFSC login expired; sign in again');
  const channel = String(profile).startsWith('platform_') ? 'api' : 'plan';
  const region = String(profile).endsWith('oversea') ? 'global' : 'cn';
  return {
    key: credential.access, expires: credential.expires, channel, region,
    endpoint: `https://${region === 'global' ? 'api.stepfun.ai' : 'api.stepfun.com'}${channel === 'plan' ? '/step_plan' : ''}/v1`,
  };
}
