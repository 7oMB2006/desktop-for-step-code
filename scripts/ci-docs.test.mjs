import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateAddedLines, validateDocumentation } from './ci-docs.mjs';

const load = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('current documentation contracts run without Desktop dependencies or runtime', () => {
  validateDocumentation();
});

test('lightweight checks reject stale pins, patch instructions and native build wiring', () => {
  for (const path of ['README.md', 'README.zh-CN.md', 'patches/README.md', 'docs/RELEASE.md', 'docs/MACOS.md',
    '.github/workflows/windows-integration.yml', '.github/actions/setup-macos/action.yml',
    '.github/workflows/macos-integration.yml', '.github/workflows/macos-acceptance.yml',
    'Desktop/scripts/stage-runtime.mjs', 'Desktop/scripts/runtime-baseline.mjs', 'scripts/ci-step-code.mjs',
    '.github/workflows/public-step-code-candidate.yml', '.github/workflows/runtime-v030-candidate.yml',
    'Desktop/package.json', 'patches/v030-candidate/README.md', 'patches/v030-candidate/manifest.json', 'patches/v018/manifest.json',
    'patches/v030/manifest.json', 'patches/public-ed1d6c0/manifest.json']) {
    assert.throws(() => validateDocumentation(name => name === path ? '' : load(name)), path);
  }
  for (const path of ['docs/MACOS.md', 'scripts/ci-step-code.mjs']) {
    assert.throws(() => validateDocumentation(name => name === path
      ? load(name).replaceAll('apply-step-code-desktop-patch.mjs', 'obsolete-applier.mjs') : load(name)), path);
  }
});

test('Windows default and documentation must move together without changing historical or Mac pins', () => {
  for (const baseline of ['v018', 'v030']) {
    const pin = JSON.parse(load(`patches/${baseline}/manifest.json`)).commit;
    const selected = path => load(path)
      .replace(/export const windowsDefaultRuntimeBaseline = 'v\d+';/, `export const windowsDefaultRuntimeBaseline = '${baseline}';`)
      .replace(/^(Windows (?:default: |默认基线：))`v\d+` \(`[a-f0-9]+`\)/m, `$1\`${baseline}\` (\`${pin}\`)`);
    validateDocumentation(selected);
    for (const path of ['README.md', 'README.zh-CN.md', 'patches/README.md', 'docs/RELEASE.md'])
      assert.throws(() => validateDocumentation(name => name === path
        ? selected(name).replace(/^Windows .+`v\d+` \(`[a-f0-9]+`\).*$/m, '') : selected(name)), /different runtime pin/);
    for (const text of ['ci-step-code.mjs all', '--ci-default', '--ci-source', 'verify-background-desktop.mjs'])
      assert.throws(() => validateDocumentation(name => name === 'README.md'
        ? selected(name).replace(text, `${text} v018`) : selected(name)), /selected Windows baseline/);
    assert.throws(() => validateDocumentation(name => name === 'patches/README.md'
      ? selected(name).replace('patches/v030/manifest.json', 'patches/public-ed1d6c0/manifest.json') : selected(name)), /patch entry/);
  }
});

test('rehearsal and legacy builds cannot silently follow another pin or bypass installer checks', () => {
  for (const [path, text] of [
    ['.github/workflows/windows-integration.yml', 'node scripts/package-verification.mjs $package --dir'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-first-run.mjs --resident-default'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-v018-process-electron.mjs --resident'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-v018-process-electron.mjs --legacy'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-resident-plugin-host-electron.mjs --legacy-control'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-playwright-preview.mjs --child-resident'],
    ['.github/workflows/windows-integration.yml', 'node scripts/verify-playwright-preview.mjs --child-legacy'],
    ['.github/workflows/windows-integration.yml', 'steps.cold_submission_package.outputs.exe'],
    ['.github/workflows/public-step-code-candidate.yml', 'all v018-resident'],
    ['.github/workflows/runtime-v030-candidate.yml', 'all v030-candidate'],
    ['.github/workflows/runtime-v030-candidate.yml', '--rollback-v018'],
    ['.github/workflows/windows-integration.yml', '--ci-default'],
    ['.github/workflows/windows-integration.yml', 'node ../scripts/ci-runtime-tasks.mjs --ci'],
    ['.github/workflows/windows-integration.yml', '--ci-source'],
    ['.github/actions/setup-macos/action.yml', '--ci-default'],
    ['Desktop/scripts/runtime-baseline.mjs', "export const rollbackRuntimeBaseline = 'v018';"],
    ['.github/workflows/runtime-v030-candidate.yml', 'node scripts/ci-runtime-upstream.mjs '],
    ['Desktop/package.json', 'node scripts/release-runtime.mjs'],
    ['Desktop/scripts/release-runtime.mjs', 'await checkEmbeddedPayload('],
    ['Desktop/scripts/release-runtime.mjs', 'await checkProcessIsolation('],
    ['Desktop/scripts/release-runtime.mjs', 'await buildWindowsInstaller('],
    ['Desktop/scripts/package-verification.mjs', 'await buildWindowsInstaller('],
  ]) assert.throws(() => validateDocumentation(name => name === path ? load(name).replace(text, '') : load(name)), text);
});

test('added conflict markers fail but removed markers and ordinary headings do not', () => {
  for (const marker of ['<<<<<<< main', '=======', '>>>>>>> branch', '||||||| base'])
    assert.throws(() => validateAddedLines(`diff --git a/a b/a\n+${marker}\n`), /conflict marker/);
  validateAddedLines('--- a/a\n+++ b/a\n-<<<<<<< old\n+# Heading\n+Ordinary explanation\n');
});
