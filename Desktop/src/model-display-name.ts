import type { Model } from './contracts';

export function friendlyModelName(model?: Pick<Model, 'provider' | 'id' | 'name'>): string | undefined {
  const name = model?.name?.trim();
  if (!name || /desktop-custom-/i.test(name) || (model?.provider.startsWith('desktop-custom-') && name === model.id))
    return undefined;
  return name;
}
