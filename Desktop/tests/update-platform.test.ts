import test from 'node:test';
import assert from 'node:assert/strict';
import { updatePlatform } from '../src/update-platform';

test('Linux explains the experimental archive and always disables installer actions', () => {
  for (const source of ['manifest', 'release-feed', undefined] as const) {
    for (const language of ['en', 'zh']) {
      const view = updatePlatform('linux', source, language);
      assert.equal(view.supportsInstaller, false);
      assert.match(view.missingPackage, /Linux x64/);
      assert.match(view.missingPackage, language === 'zh' ? /发布说明/ : /release notes/);
    }
  }
});

test('Windows and macOS retain installer support and their own release guidance', () => {
  for (const [platform, label] of [['win32', 'Windows x64'], ['darwin', 'macOS Apple Silicon']] as const) {
    assert.deepEqual(updatePlatform(platform, 'manifest', 'en'), { supportsInstaller: true,
      missingPackage: `This release has no ${label} installer yet.` });
    assert.equal(updatePlatform(platform, 'release-feed', 'zh').missingPackage, `请在发布页核对 ${label} 安装包。`);
  }
  assert.equal(updatePlatform('unknown', 'manifest', 'en').supportsInstaller, false);
});
