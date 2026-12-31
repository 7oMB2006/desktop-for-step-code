export const FRONTEND_API_VERSION = 1;
export const localFrontendPermission = value => ['agent.follow', 'agent.sessions', 'frontend.channel'].includes(value);
export const FRONTEND_PERMISSIONS = Object.freeze([
  'account.voices', 'account.models', 'account.usage',
  'model.text', 'model.asr', 'model.tts', 'model.image',
  'model.audio', 'model.music', 'model.transcription', 'model.realtime', 'model.audiochat',
  'agent.message', 'agent.task', 'agent.files', 'agent.context', 'agent.frontend',
  'agent.activity', 'frontend.open', 'appearance.background.apply', 'agent.follow', 'agent.sessions', 'frontend.channel',
]);

export function frontendPermission(value) {
  return typeof value === 'string' && FRONTEND_PERMISSIONS.includes(value);
}

export function parseFrontendCapabilities(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { version, permissions, storage, bindings } = value;
  if (bindings !== undefined && bindings !== true) return;
  if (storage !== undefined && (!Array.isArray(storage) || !storage.length || storage.length > 3
    || new Set(storage).size !== storage.length || !storage.every(s => ['plugin', 'workspace', 'account'].includes(s)))) return;
  if (Object.keys(value).length !== 2 + Number(!!storage) + Number(!!bindings) || !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'permissions')
    || version !== FRONTEND_API_VERSION || !Array.isArray(permissions)
    || !permissions.length && !storage && !bindings || permissions.length > FRONTEND_PERMISSIONS.length
    || new Set(permissions).size !== permissions.length || !permissions.every(frontendPermission)) return;
  return { version, permissions: [...permissions], ...(storage && { storage: [...storage] }), ...(bindings && { bindings: true }) };
}
