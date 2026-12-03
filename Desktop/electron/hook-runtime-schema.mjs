export const hookOrigins = ['local', 'queue', 'remote', 'goal', 'cron', 'workflow', 'subagent', 'external'];
export const hookInterventions = ['prompt.beforeSubmit', 'tool.beforeExecute'];
export const hookObservations = [
  'session.opened', 'session.closed', 'run.started', 'run.settled', 'turn.started', 'turn.finished',
  'context.compacted', 'context.compactionFailed', 'approval.requested', 'approval.resolved', 'tool.progress', 'tool.finished',
  'subagent.started', 'subagent.settled', 'goal.settled', 'cron.fired', 'cron.settled', 'workflow.nodeSettled', 'workflow.settled',
];
export const hookRuntimeActions = ['local.notify', 'panel.publish', 'artifact.emit', 'command.runRecipe', 'http.postProfile'];
const categories = ['read', 'write', 'edit', 'command', 'search', 'other'];
const phases = ['announced', 'updated', 'ended'];
const toolFields = ['tool.name', 'tool.projectPath'];
const reserved = new Set(['__proto__', 'constructor', 'prototype']);

function invalid() { throw new Error('hooks:invalid-runtime-definition'); }
export function hookId(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/u.test(value) && !reserved.has(value);
}
export function hookObject(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}
function exact(value, required, optional = []) {
  if (!hookObject(value) || !required.every(key => Object.hasOwn(value, key))
    || !Object.keys(value).every(key => required.includes(key) || optional.includes(key))) invalid();
}
function list(value, max, accepts) {
  if (!Array.isArray(value) || value.length > max || !value.every(accepts) || new Set(value).size !== value.length) invalid();
  return value.slice();
}
export function parseHookFieldNames(value) { return list(value, 12, hookId); }

export function parseHookRuntimeScope(value) {
  exact(value, ['id', 'on', 'origins'], ['match', 'fields', 'amend', 'actions']);
  const { id, on } = value;
  if (!hookId(id) || !hookObservations.includes(on) && !hookInterventions.includes(on)) invalid();
  const origins = list(value.origins, hookOrigins.length, origin => hookOrigins.includes(origin));
  if (!origins.length) invalid();
  const match = value.match === undefined ? {} : value.match;
  exact(match, [], on === 'tool.progress' ? ['category', 'phase']
    : on === 'tool.beforeExecute' || on === 'tool.finished' ? ['category'] : []);
  const { category, phase } = match;
  if (category !== undefined && !categories.includes(category) || phase !== undefined && !phases.includes(phase)) invalid();
  const fields = list(value.fields === undefined ? [] : value.fields, 2, field => toolFields.includes(field));
  if (fields.length && !['tool.beforeExecute', 'tool.finished', 'tool.progress'].includes(on)) invalid();
  const amend = list(value.amend === undefined ? [] : value.amend, 1, field => field === 'tool.projectPath');
  if (amend.length && (on !== 'tool.beforeExecute' || !['write', 'edit'].includes(category) || !fields.includes('tool.projectPath'))) invalid();
  if (value.actions !== undefined && (!Array.isArray(value.actions) || value.actions.length > 8)) invalid();
  const actions = (value.actions ?? []).map(action => {
    exact(action, ['id', 'kind', 'fields']);
    if (!hookId(action.id) || !hookRuntimeActions.includes(action.kind)) invalid();
    const fields = parseHookFieldNames(action.fields);
    if (['local.notify', 'command.runRecipe'].includes(action.kind) && fields.length) invalid();
    return { id: action.id, kind: action.kind, fields };
  });
  if (new Set(actions.map(action => action.id)).size !== actions.length || hookInterventions.includes(on) && actions.length) invalid();
  return { id, on, origins, match: { ...(category && { category }), ...(phase && { phase }) }, fields, amend, actions };
}

export function parseHookRuntimeDeclaration(value) {
  exact(value, ['apiVersion', 'abi', 'handlers']);
  if (value.apiVersion !== 1 || value.abi !== 'wasm-json-v1') throw new Error('hooks:unsupported-version');
  if (!Array.isArray(value.handlers) || !value.handlers.length || value.handlers.length > 24) invalid();
  const handlers = value.handlers.map(handler => {
    if (!hookObject(handler)) invalid();
    const { module, ...scope } = handler;
    const parsed = parseHookRuntimeScope(scope);
    if (module !== `hooks/${parsed.id}.wasm`) invalid();
    return { ...parsed, module };
  });
  if (new Set(handlers.map(handler => handler.id)).size !== handlers.length) invalid();
  return { apiVersion: 1, abi: 'wasm-json-v1', handlers };
}

export function hookRuntimeScope(handler) {
  const { module: _module, ...scope } = handler;
  return scope;
}

export function parseHookRecord(value, fields) {
  if (!hookObject(value) || Object.keys(value).length > 12) invalid();
  for (const [key, item] of Object.entries(value)) {
    if (!hookId(key) || fields && !fields.includes(key) || !(item === null || typeof item === 'boolean'
      || Number.isSafeInteger(item) && Math.abs(item) <= 1e9
      || typeof item === 'string' && item.length <= 320 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(item))) invalid();
  }
  return { ...value };
}

export function parseHookRuntimeOutput(value, scope) {
  const sync = hookInterventions.includes(scope.on);
  exact(value, sync ? ['decision'] : [], sync ? [] : ['state', 'actions']);
  if (sync) {
    const decision = value.decision;
    if (!hookObject(decision)) invalid();
    if (decision.kind === 'continue') exact(decision, ['kind']);
    else if (decision.kind === 'block' || decision.kind === 'require-confirmation') {
      exact(decision, ['kind'], ['reason']);
      if (decision.reason !== undefined && !hookId(decision.reason)) invalid();
    } else if (decision.kind === 'amend') {
      exact(decision, ['kind', 'changes']);
      exact(decision.changes, ['path']);
      if (!scope.amend.includes('tool.projectPath') || typeof decision.changes.path !== 'string'
        || !decision.changes.path || decision.changes.path.length > 1024) invalid();
    } else invalid();
    return { decision };
  }
  const { state, actions } = value;
  if (actions !== undefined && (!Array.isArray(actions) || actions.length > 4)) invalid();
  const requests = (actions ?? []).map(action => {
    exact(action, ['id', 'params']);
    const allowed = scope.actions.find(item => item.id === action.id);
    if (!allowed) invalid();
    return { id: allowed.id, params: parseHookRecord(action.params, allowed.fields) };
  });
  if (new Set(requests.map(action => action.id)).size !== requests.length) invalid();
  return { ...(state !== undefined && { state: parseHookRecord(state) }), actions: requests };
}
