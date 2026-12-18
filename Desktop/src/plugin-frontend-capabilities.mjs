export const FRONTEND_API_VERSION = 1;
export const FRONTEND_PERMISSIONS = Object.freeze([
  'account.voices', 'account.models', 'account.usage',
  'model.text', 'model.asr', 'model.tts', 'model.image',
  'agent.message', 'agent.task', 'agent.files', 'agent.context', 'agent.frontend',
  'appearance.background.apply',
]);

export function frontendPermission(value) {
  return typeof value === 'string' && FRONTEND_PERMISSIONS.includes(value);
}

export function parseFrontendCapabilities(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { version, permissions } = value;
  if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'permissions')
    || version !== FRONTEND_API_VERSION || !Array.isArray(permissions)
    || !permissions.length || permissions.length > FRONTEND_PERMISSIONS.length
    || new Set(permissions).size !== permissions.length || !permissions.every(frontendPermission)) return;
  return { version, permissions: [...permissions] };
}
