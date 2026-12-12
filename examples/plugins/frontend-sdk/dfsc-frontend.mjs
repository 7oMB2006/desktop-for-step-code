export class FrontendHostError extends Error {
  constructor(code) {
    super(code);
    this.name = 'FrontendHostError';
    this.code = code;
  }
}

const codes = new Set([
  'UNAVAILABLE', 'UNDECLARED', 'INVALID_REQUEST', 'STALE_CONTEXT', 'DENIED',
  'REPLAY', 'BUSY', 'CANCELLED', 'TIMEOUT', 'PROVIDER_FAILED',
]);

export async function connectFrontendHost(bridge = globalThis.dfscHost) {
  if (!bridge || bridge.version !== 1 || ['context', 'invoke', 'cancel', 'subscribe'].some(name => typeof bridge[name] !== 'function'))
    throw new FrontendHostError('UNAVAILABLE');
  const unwrap = async operation => {
    let response;
    try { response = await operation(); } catch { throw new FrontendHostError('STALE_CONTEXT'); }
    if (response?.ok === true) return response.value;
    throw new FrontendHostError(codes.has(response?.error) ? response.error : 'UNAVAILABLE');
  };
  const context = () => unwrap(() => bridge.context());
  const initial = await context();
  if (initial?.version !== 1 || !Array.isArray(initial.permissions)) throw new FrontendHostError('UNAVAILABLE');
  const permissions = new Set(initial.permissions.map(item => item.permission));
  return Object.freeze({
    version: 1,
    context,
    subscribe: listener => bridge.subscribe(listener),
    begin(permission, input = {}) {
      if (!permissions.has(permission)) throw new FrontendHostError('UNDECLARED');
      const id = globalThis.crypto.randomUUID();
      return Object.freeze({
        id,
        result: unwrap(() => bridge.invoke(id, permission, input)),
        cancel: () => unwrap(() => bridge.cancel(id)),
      });
    },
  });
}
