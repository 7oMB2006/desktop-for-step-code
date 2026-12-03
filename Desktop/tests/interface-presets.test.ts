import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeInterfaceSettings, selectInterfacePreset, validateInterfaceSettings } from '../src/interface-presets';

test('interface presets affect presentation options only', () => {
  assert.deepEqual(selectInterfacePreset('simple'), { preset: 'simple', hideProcess: false, thinkingExpanded: false, toolsExpanded: false, performanceVisible: true, groupTools: false, compactProcess: true });
  assert.deepEqual(selectInterfacePreset('standard'), { preset: 'standard', hideProcess: false, thinkingExpanded: false, toolsExpanded: false, performanceVisible: true, groupTools: true, compactProcess: true });
  assert.deepEqual(selectInterfacePreset('detailed'), { preset: 'detailed', hideProcess: false, thinkingExpanded: false, toolsExpanded: false, performanceVisible: true, groupTools: true, compactProcess: false });
});

test('draft normalization restores preset values and bounds custom data', () => {
  assert.deepEqual(normalizeInterfaceSettings({ preset: 'simple', performanceVisible: false }), selectInterfacePreset('simple'));
  assert.deepEqual(normalizeInterfaceSettings({ preset: 'custom', thinkingExpanded: true, toolsExpanded: 'yes', performanceVisible: false }), {
    preset: 'custom', hideProcess: false, thinkingExpanded: true, toolsExpanded: false, performanceVisible: false, groupTools: true, compactProcess: false,
  });
  for (const value of [undefined, null, {}, [], 42, { preset: 'invalid' }]) assert.deepEqual(normalizeInterfaceSettings(value), selectInterfacePreset('simple'));
  for (const preset of ['standard', 'detailed'] as const) assert.deepEqual(normalizeInterfaceSettings({ preset }), selectInterfacePreset(preset));
});

test('IPC validation rejects invalid interface patches and drops unrelated fields', () => {
  for (const value of [null, [], 'simple', { preset: 'unknown' }, { preset: 'custom', toolsExpanded: 'yes' }, { preset: 'custom', compactProcess: 'yes' }, { preset: 'custom', hideProcess: 'yes' }]) {
    assert.throws(() => validateInterfaceSettings(value), /Invalid interface/);
  }
  assert.deepEqual(validateInterfaceSettings({ ...selectInterfacePreset('simple'), permissionPreset: 'full-access' }), selectInterfacePreset('simple'));
});

test('custom settings preserve grouping independently of tool expansion', () => {
  const custom = { ...selectInterfacePreset('simple'), preset: 'custom', toolsExpanded: true };
  assert.deepEqual(normalizeInterfaceSettings(custom), custom);
});
