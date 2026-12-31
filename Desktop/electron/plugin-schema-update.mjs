import { randomUUID } from 'node:crypto';
import { parseConfigurationSchema, validateValue } from './plugin-configuration.mjs';
import { digest, object, PluginFileError } from './plugin-files.mjs';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = (value, allowed) => {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new PluginFileError('invalid-configuration');
};
export function parseConfigurationJson(bytes) {
  const text = bytes.toString('utf8'), value = JSON.parse(text);
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/gu) ?? [];
  const stack = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ':') {
      const key = JSON.parse(token), names = stack.at(-1);
      if (!names || names.has(key)) throw new PluginFileError('invalid-configuration');
      names.add(key);
    }
  }
  return value;
}
export function strictConfigurationSchema(raw) {
  keys(raw, ['schemaVersion', 'consumer', 'groups', 'modelConnection']);
  keys(raw.consumer, ['kind', 'server']);
  if (!Array.isArray(raw.groups)) throw new PluginFileError('invalid-configuration');
  for (const group of raw.groups) {
    keys(group, ['id', 'title', 'fields']);
    if (!Array.isArray(group.fields)) throw new PluginFileError('invalid-configuration');
    for (const field of group.fields) {
      const extra = field?.type === 'number' ? ['min', 'max'] : field?.type === 'enum' ? ['options']
        : field?.type === 'path' ? ['selection'] : [];
      keys(field, ['id', 'type', 'label', 'help', 'required', 'maxLength', 'default', ...extra]);
      if (Object.hasOwn(field, 'default') && typeof field.default !== (field.type === 'number' ? 'number'
        : field.type === 'boolean' ? 'boolean' : 'string')) throw new PluginFileError('invalid-configuration');
      if (field.type === 'enum') {
        if (!Array.isArray(field.options)) throw new PluginFileError('invalid-configuration');
        for (const option of field.options) keys(option, ['value', 'label']);
      }
    }
  }
  return parseConfigurationSchema(raw);
}

// Compare every field before deciding. Byte hashes continue to bind exact files.
export function compareConfigurationSchemas(previous, next) {
  return compareSchemas(previous, next, false);
}
function compareSchemas(previous, next, hosted) {
  let old, candidate;
  try { old = strictConfigurationSchema(previous); candidate = strictConfigurationSchema(next); }
  catch { return { status: 'unsupported', changes: [{ code: 'invalid-schema' }] }; }
  const changes = [];
  const add = (code, field) => changes.push({ code, ...(field ? { field } : {}) });
  if (!equal(old.consumer, candidate.consumer)) add('consumer-changed');
  if (hosted && !equal(old.modelConnection, candidate.modelConnection)) add('consumer-changed');
  const fields = schema => new Map(schema.groups.flatMap(group => group.fields).map(field => [field.id, field]));
  const before = fields(old), after = fields(candidate);
  for (const [id, field] of before) {
    const target = after.get(id);
    if (!target) { add('field-removed', id); continue; }
    if (field.type !== target.type) { add('type-changed', id); continue; }
    if (Object.hasOwn(field, 'default') !== Object.hasOwn(target, 'default')
      || !equal(field.default, target.default)) add('default-changed', id);
    for (const constraint of ['required', 'maxLength', 'min', 'max', 'selection']) {
      if (!equal(field[constraint], target[constraint])) add(
        hosted && constraint === 'required' && field.required && !target.required
          ? 'required-relaxed' : 'constraint-changed', id);
    }
    if (field.type === 'enum') {
      if (field.options.some(option => !target.options.some(item => item.value === option.value)))
        add('option-removed', id);
      else if (!equal(field.options, target.options)) add('options-extended', id);
    }
    if (field.label !== target.label || field.help !== target.help) add('presentation', id);
  }
  for (const [id, field] of after) {
    if (before.has(id)) continue;
    if (field.type === 'secret') add('secret-added', id);
    if (Object.hasOwn(field, 'default')) add('default-changed', id);
    if (field.required) add('input-required', id);
    if (field.type !== 'secret' && !field.required && !Object.hasOwn(field, 'default')) add('optional-added', id);
  }
  if (!changes.length) add('presentation');
  const compatible = new Set(['presentation', 'options-extended', 'optional-added', 'required-relaxed']);
  return { status: changes.every(change => compatible.has(change.code)) ? 'compatible'
    : changes.some(change => !compatible.has(change.code) && change.code !== 'input-required')
      ? 'unsupported' : 'needs-input', changes };
}

export function compareHostedConfigurationSchemas(previous, next, oldHost, newHost) {
  const compatible = (value, consumer) => {
    keys(value, ['$schema', 'schemaVersion', 'hostApiVersion', 'consumer', 'capabilities', 'independentCapabilities', 'independentTools', 'routing']);
    keys(value.consumer, ['kind', 'server']);
    const list = items => Array.isArray(items) && items.every(item => typeof item === 'string')
      && new Set(items).size === items.length;
    // The standalone update worker does not ship the launch SDK. A grouped upgrade
    // must still account for every capability exactly once before asking for reselection.
    if (value.routing !== undefined) {
      keys(value.routing, ['version', 'groups']);
      const { version, groups } = value.routing;
      if (version !== 1 || !Array.isArray(groups) || !groups.length || groups.length > 5
        || !list(groups.map(g => g.id))) return false;
      const all = [];
      for (const group of groups) {
        keys(group, ['id', 'required', 'optional', 'sources', 'sameAccount']);
        if (!/^[a-z][a-z0-9_-]{0,47}$/u.test(group.id) || ['constructor', 'prototype'].includes(group.id)
          || !list(group.required) || !list(group.optional) || !list(group.sources) || !group.sources.length
          || group.sources.some(s => !['host', 'independent'].includes(s))
          || group.sameAccount !== undefined && group.sameAccount !== true) return false;
        const members = [...group.required, ...group.optional];
        if (!members.length || group.sources.includes('independent')
          && members.some(id => !value.independentCapabilities?.includes(id))) return false;
        all.push(...members);
      }
      if (!list(all) || !equal(all.sort(), [...value.capabilities].sort())) return false;
    }
    return value.schemaVersion === 1 && value.hostApiVersion === 1
      && (value.$schema === undefined || typeof value.$schema === 'string'
        && value.$schema.length > 0 && value.$schema.length <= 512 && !value.$schema.includes('\0'))
      && equal(value.consumer, { kind: 'mcp-stdio', server: consumer.server })
      && list(value.capabilities) && value.capabilities.length > 0
      && value.capabilities.every(item => ['model.text', 'model.video', 'model.asr', 'model.tts', 'model.image',
        'model.audio', 'model.music', 'model.transcription', 'model.realtime', 'model.audiochat'].includes(item))
      && (value.independentTools === undefined || value.independentTools === true)
      && (value.independentCapabilities === undefined || list(value.independentCapabilities) && value.independentCapabilities.length
        && value.independentCapabilities.every(item => value.capabilities.includes(item)));
  };
  const unsupported = { status: 'unsupported', changes: [{ code: 'host-migration-unsupported' }] };
  try {
    if (!compatible(oldHost, strictConfigurationSchema(previous).consumer)
      || !compatible(newHost, strictConfigurationSchema(next).consumer)
      || oldHost.capabilities.some(item => !newHost.capabilities.includes(item))
      || oldHost.independentTools && !newHost.independentTools
      || oldHost.independentCapabilities?.some(item => !newHost.independentCapabilities?.includes(item))) return unsupported;
    const comparison = compareSchemas(previous, next, true);
    if (comparison.status !== 'compatible'
      || comparison.changes.some(({ code }) => !['presentation', 'required-relaxed'].includes(code))) return unsupported;
    const added = newHost.capabilities.filter(item => !oldHost.capabilities.includes(item));
    if (added.some(item => newHost.routing?.groups.some(group => group.required.includes(item)))) return unsupported;
    return { status: 'compatible', changes: [...comparison.changes,
      ...added.map(field => ({ code: 'capability-added', field })), { code: 'host-reconfigure' }] };
  } catch { return unsupported; }
}

export function validateConfigurationSnapshot(context, nextSchema) {
  const { saved, receipt, schema } = context;
  if (!saved || !context.committed) throw new PluginFileError('stale-configuration');
  const fieldsAllowed = ['version', 'instance', 'id', 'schemaHash', 'revision', 'values', 'secrets'];
  // This revision link belongs to the old package only. Never copy it to the migrated snapshot.
  if (receipt.id === 'dfsc-stepaudio' && typeof saved.hostSelection === 'string'
    && /^[a-f0-9]{64}$/u.test(saved.hostSelection)) fieldsAllowed.push('hostSelection');
  keys(saved, fieldsAllowed);
  const fields = schema.groups.flatMap(group => group.fields);
  if (Object.keys(saved.values).some(id => !fields.some(field => field.id === id && field.type !== 'secret'))
    || Object.keys(saved.secrets).some(id => !fields.some(field => field.id === id && field.type === 'secret')))
    throw new PluginFileError('stale-configuration');
  for (const field of nextSchema.groups.flatMap(group => group.fields)) {
    const value = field.type === 'secret' ? saved.secrets[field.id] : saved.values[field.id];
    if (value === undefined && field.default !== undefined) validateValue(field, field.default);
    else validateValue(field, value);
  }
}
export function migrateConfigurationSnapshot(context, nextSchemaHash, nextSchema) {
  validateConfigurationSnapshot(context, nextSchema);
  const { saved, receipt } = context;
  const snapshot = { version: 1, instance: receipt.instance, id: receipt.id, schemaHash: nextSchemaHash,
    revision: digest(randomUUID()), values: { ...saved.values }, secrets: { ...saved.secrets } };
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') + 1 > 256 * 1024)
    throw new PluginFileError('too-large');
  return snapshot;
}
