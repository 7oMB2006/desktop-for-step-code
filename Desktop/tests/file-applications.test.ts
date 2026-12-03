import assert from 'node:assert/strict';
import test from 'node:test';
import { associationRequest, assertFileAssociationSupport, fileApplications } from '../electron/file-applications';

test('file association helpers are reserved for Windows and macOS', () => {
  for (const platform of ['win32', 'darwin']) assert.doesNotThrow(() => assertFileAssociationSupport(platform));
  for (const platform of ['linux', 'freebsd']) assert.throws(() => assertFileAssociationSupport(platform), /unavailable on this platform/);
});

test('Linux rejects direct application-picker requests and does not enumerate native associations', { skip: process.platform !== 'linux' }, async () => {
  assert.deepEqual(await fileApplications('unused.ps1', '.txt', '/tmp/fixture.txt'), []);
  for (const action of ['other', 'open']) {
    await assert.rejects(associationRequest('unused.ps1', { action, path: '/tmp/fixture.txt' }), /unavailable on this platform/);
  }
});
