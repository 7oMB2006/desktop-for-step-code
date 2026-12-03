import { parseHookRuntimeDeclaration } from './hook-runtime-schema.mjs';

const localId = /^[a-z][a-z0-9_-]{0,63}$/u;
const pluginId = /^[a-z][a-z0-9_-]{0,127}$/u;
const reserved = new Set(['constructor', 'prototype', '__proto__']);
const categories = new Set(['read', 'write', 'edit', 'command', 'search', 'other']);
const phases = new Set(['announced', 'updated', 'ended']);

function invalid() { throw new Error('hooks:invalid-definition'); }

function exact(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || !required.every(key => Object.hasOwn(value, key))
    || !Object.keys(value).every(key => required.includes(key) || optional.includes(key))) invalid();
}

function id(value, format = localId) {
  return typeof value === 'string' && !reserved.has(value) && format.test(value);
}

export function hookActionParts(value) {
  if (typeof value !== 'string' || !value.startsWith('plugin:')) return undefined;
  const parts = value.slice(7).split('/');
  return parts.length === 2 && id(parts[0], pluginId) && id(parts[1])
    ? { pluginId: parts[0], actionId: parts[1] } : undefined;
}

export function parseHookRule(value) {
  exact(value, ['id', 'on', 'match', 'action']);
  if (!id(value.id)) invalid();
  exact(value.action, ['id', 'params']);
  if (value.on === 'task.completed') {
    exact(value.match, []);
    exact(value.action.params, ['preset']);
    if (value.action.id !== 'local.notify' || value.action.params.preset !== 'task-finished') invalid();
    return { id: value.id, on: value.on, match: {}, action: { id: 'local.notify', params: { preset: 'task-finished' } } };
  }
  if (value.on !== 'tool.progress' || !hookActionParts(value.action.id)) invalid();
  exact(value.match, [], ['category', 'phase']);
  exact(value.action.params, []);
  const { category, phase } = value.match;
  if (Object.hasOwn(value.match, 'category') && !categories.has(category)
    || Object.hasOwn(value.match, 'phase') && !phases.has(phase)) invalid();
  return {
    id: value.id, on: value.on,
    match: { ...(category && { category }), ...(phase && { phase }) },
    action: { id: value.action.id, params: {} },
  };
}

export function parseHookFile(value, owner) {
  exact(value, ['schemaVersion', 'hooksApiVersion', 'rules'], owner === undefined ? [] : ['actions', 'runtime']);
  if (value.schemaVersion !== 1 || value.hooksApiVersion !== 1) throw new Error('hooks:unsupported-version');
  if (!Array.isArray(value.rules) || value.rules.length > 32) invalid();
  const rules = Array.from(value.rules, parseHookRule);
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) invalid();
  if (owner === undefined) return { schemaVersion: 1, hooksApiVersion: 1, rules };
  const runtime = value.runtime === undefined ? undefined : parseHookRuntimeDeclaration(value.runtime);
  const options = value.actions === undefined && runtime ? [] : value.actions;
  if (!id(owner, pluginId) || !Array.isArray(options) || !options.length && !runtime || options.length > 16) invalid();
  const actions = Array.from(options, action => {
    exact(action, ['id', 'kind', 'view']);
    if (!id(action.id) || action.kind !== 'status-card' || action.view !== 'progress') invalid();
    return { id: action.id, kind: 'status-card', view: 'progress' };
  });
  const names = new Set(actions.map(action => `plugin:${owner}/${action.id}`));
  if (names.size !== actions.length || rules.some(rule => !names.has(rule.action.id))) invalid();
  return { schemaVersion: 1, hooksApiVersion: 1, ...(value.actions !== undefined && { actions }), rules, ...(runtime && { runtime }) };
}
