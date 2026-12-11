import type { Model } from './contracts';

export function friendlyModelName(model?: Pick<Model, 'name'>): string | undefined {
  const name = model?.name?.trim();
  return name && !/desktop-custom-/i.test(name) ? name : undefined;
}

export const unconfirmedModelName = (language: 'zh' | 'en') => language === 'zh' ? '模型待确认' : 'Model not confirmed';
