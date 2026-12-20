const maxProperties = 64;
const maxOptions = 32;
const maxLabelLength = 120;
const maxSliderMagnitude = 1_000_000;
const reservedIds = new Set(['constructor', 'prototype']);
const validId = id => /^[a-z][a-z0-9]{0,63}$/.test(id) && !reservedIds.has(id);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = value => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, maxLabelLength) : '';
const comboValue = value => (typeof value === 'string' && value.length <= 128 && !/[\p{Cc}\p{Cf}]/u.test(value))
  || (typeof value === 'number' && Number.isFinite(value));

function control(id, definition) {
  if (!validId(id) || !record(definition)
    || (Object.hasOwn(definition, 'condition') && definition.condition !== '')) return null;
  const { type, value, order } = definition;
  const base = { id, type, label: label(definition.text) || id, defaultValue: value };
  const position = Number.isSafeInteger(order) && order >= 0 ? order : Number.MAX_SAFE_INTEGER;
  if (type === 'bool' && typeof value === 'boolean') return { position, field: base };
  if (type === 'slider') {
    const { min, max, fraction, step } = definition;
    if ((fraction !== undefined && fraction !== false) || (step !== undefined && step !== 1)
      || ![min, max, value].every(n => Number.isInteger(n) && Math.abs(n) <= maxSliderMagnitude)
      || min >= max || value < min || value > max) return null;
    return { position, field: { ...base, min, max, step: 1 } };
  }
  if (type === 'combo') {
    const { options } = definition;
    if (!Array.isArray(options) || options.length === 0 || options.length > maxOptions) return null;
    const seen = new Set();
    const choices = [];
    for (const option of options) {
      if (!record(option) || !comboValue(option.value) || seen.has(option.value)) return null;
      seen.add(option.value);
      choices.push({ value: option.value, label: label(option.label) || label(String(option.value)) || id });
    }
    if (!seen.has(value)) return null;
    return { position, field: { ...base, options: choices } };
  }
  return null;
}

// Declarations are inert metadata. Only a separately supported adapter makes a control effective.
export function normalizeWallpaperProperties(properties) {
  if (!record(properties)) return [];
  const fields = [];
  for (const [id, definition] of Object.entries(properties)) {
    const entry = control(id, definition);
    if (entry) fields.push(entry);
  }
  return fields.sort((a, b) => a.position - b.position).slice(0, maxProperties).map(({ field }) => field);
}

function accepts(field, value) {
  switch (field.type) {
    case 'bool': return typeof value === 'boolean';
    case 'slider': return Number.isInteger(value) && value >= field.min && value <= field.max;
    case 'combo': return field.options.some(option => option.value === value);
    default: return false;
  }
}

// The caller passes only the normalized controls supported by the selected adapter.
export function buildWallpaperPropertyPatch(fields, changes) {
  if (!record(changes)) return null;
  const entries = Object.entries(changes);
  if (entries.length === 0 || entries.length > maxProperties) return null;
  const byId = new Map(fields.map(field => [field.id, field]));
  for (const [id, value] of entries) {
    const field = byId.get(id);
    if (!field || !validId(id) || !accepts(field, value)) return null;
  }
  return Object.fromEntries(entries.map(([id, value]) => [id, { value }]));
}
