import assert from 'node:assert/strict';
import test from 'node:test';
import { androidPreferences } from '../android-remote/preferences';

test('Android preferences keep presentation choices, not a connection grant', () => {
  assert.deepEqual(androidPreferences({
    theme: 'dark', language: 'en', host: 'fixture', canSend: true, deviceGrant: 'sample',
  }), { theme: 'dark', language: 'en' });
  assert.deepEqual(androidPreferences({ theme: 'light', language: 'zh' }), { theme: 'light', language: 'zh' });
});

test('unknown or missing presentation settings follow the system', () => {
  assert.deepEqual(androidPreferences(null), { theme: 'system', language: 'system' });
  assert.deepEqual(androidPreferences({ theme: 'other', language: ['en'] }), { theme: 'system', language: 'system' });
  assert.deepEqual(androidPreferences({ theme: 'dark' }), { theme: 'dark', language: 'system' });
});
