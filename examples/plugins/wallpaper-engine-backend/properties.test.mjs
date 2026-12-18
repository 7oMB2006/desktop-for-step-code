import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildWallpaperPropertyPatch, normalizeWallpaperProperties } from './properties.mjs';

const definitions = {
  showtitle: { type: 'bool', text: 'Show title', value: false, order: 4 },
  speed: { type: 'slider', text: 'Flow speed', value: 60, min: 0, max: 150, order: 2, fraction: false },
  quality: { type: 'combo', text: 'Quality', value: 'balanced', order: 0,
    options: [{ label: 'Eco', value: 'eco' }, { label: 'Balanced', value: 'balanced' }] },
};

test('maps declared controls in display order without copying extra fields', () => {
  assert.deepEqual(normalizeWallpaperProperties({
    ...definitions, speed: { ...definitions.speed, group: 'visual', arbitrary: 'discard' },
  }), [
    { id: 'quality', type: 'combo', label: 'Quality', defaultValue: 'balanced', options: definitions.quality.options },
    { id: 'speed', type: 'slider', label: 'Flow speed', defaultValue: 60, min: 0, max: 150, step: 1 },
    { id: 'showtitle', type: 'bool', label: 'Show title', defaultValue: false },
  ]);
});

test('skips unsupported, conditional, oversized and malformed property declarations', () => {
  const definitions = JSON.parse('{"__proto__":{"type":"bool","value":true},"constructor":{"type":"bool","value":true}}');
  Object.assign(definitions, {
    coercion: { type: 'bool', value: 'false' },
    guarded: { type: 'bool', value: true, condition: 'not evaluated' },
    text: { type: 'textinput', value: 'ignored' },
    broken: { type: 'slider', value: 10, min: 0, max: 5 },
    decimal: { type: 'slider', value: 1, min: 0, max: 5, fraction: true },
    alternate: { type: 'slider', value: 1, min: 0, max: 5, step: 2 },
    duplicate: { type: 'combo', value: 1, options: [{ value: 1 }, { value: 1 }] },
    missingdefault: { type: 'combo', value: 1, options: [{ value: 2 }] },
    largecombo: { type: 'combo', value: 1, options: Array.from({ length: 33 }, (_, value) => ({ value })) },
    'not.allowed': { type: 'bool', value: true },
    clean: { type: 'bool', value: true, text: 'Hello\u202e\u0000world' },
  });
  assert.deepEqual(normalizeWallpaperProperties(definitions),
    [{ id: 'clean', type: 'bool', label: 'Hello  world', defaultValue: true }]);
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`item${i}`, { type: 'bool', value: true, order: 80 - i }]));
  assert.equal(normalizeWallpaperProperties(many).length, 64);
  assert.equal(normalizeWallpaperProperties(many)[0].id, 'item79');
});

test('serializes only validated edits and rejects a bad patch as a whole', () => {
  const controls = normalizeWallpaperProperties(definitions);
  assert.deepEqual(buildWallpaperPropertyPatch(controls, { speed: 0, showtitle: true }),
    { speed: { value: 0 }, showtitle: { value: true } });
  assert.deepEqual(buildWallpaperPropertyPatch(controls, { quality: 'eco', speed: 150, showtitle: false }),
    { quality: { value: 'eco' }, speed: { value: 150 }, showtitle: { value: false } });
  for (const patch of [{ speed: 151 }, { speed: 0.1 }, { speed: '0' }, { showtitle: 0 }, { showtitle: null },
    { speed: 0, quality: 'missing' }, { script: true }, { brightness: 50 }, {}, []]) {
    assert.equal(buildWallpaperPropertyPatch(controls, patch), null);
  }
  const onlySpeed = controls.filter(control => control.id === 'speed');
  assert.equal(buildWallpaperPropertyPatch(onlySpeed, { showtitle: true }), null);
});
