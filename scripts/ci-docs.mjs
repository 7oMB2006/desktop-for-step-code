import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(join(root, path), 'utf8');

// These contracts also run in runtime-staging.test.ts; docs-only changes must
// not bypass the instructions that keep the runtime pin and patch chain aligned.
export function validateDocumentation(load = read) {
  const selector = load('Desktop/scripts/runtime-baseline.mjs');
  const baseline = selector.match(/export const windowsDefaultRuntimeBaseline = '(v\d{3})';/)?.[1];
  assert.ok(['v018', 'v030'].includes(baseline), 'Missing reviewed default runtime baseline');
  assert.ok(selector.includes("export const rollbackRuntimeBaseline = 'v018';"));
  const patches = load('patches/README.md');
  const pins = {};
  for (const [name, entry] of Object.entries({
    v018: 'patches/v018/step-code-desktop.patch',
    v030: 'patches/v030/manifest.json',
  })) {
    const { commit } = JSON.parse(load(`patches/${name}/manifest.json`));
    assert.match(commit ?? '', /^[0-9a-f]{40}$/, 'Invalid documented runtime pin');
    pins[name] = commit;
    assert.ok(patches.includes(`| \`${name}\` | \`${commit}\` | \`${entry}\` |`), `Unexpected ${name} patch entry`);
  }
  assert.ok(selector.includes("export const evaluationRuntimeBaseline = 'public-ed1d6c0';")
    && selector.includes('export const evaluationPatchFile = `patches/${evaluationRuntimeBaseline}/manifest.json`;'));
  assert.equal(JSON.parse(load('patches/public-ed1d6c0/manifest.json')).upstreamCommit, pins.v030);
  assert.match(load('Desktop/scripts/stage-runtime.mjs'), /const PINNED_COMMIT = integrationManifest.commit/);
  for (const doc of ['README.md', 'README.zh-CN.md', 'patches/README.md', 'docs/RELEASE.md']) {
    const markers = load(doc).split(/\r?\n/).filter(line => /^Windows (?:default: |默认基线：)/.test(line));
    const zh = doc === 'README.zh-CN.md' || doc === 'docs/RELEASE.md';
    const pin = `\`${baseline}\` (\`${pins[baseline]}\`)`;
    assert.deepEqual(markers, [zh ? `Windows 默认基线：${pin}。` : `Windows default: ${pin}.`], `${doc} documents a different runtime pin`);
  }
  for (const doc of ['README.md', 'README.zh-CN.md']) {
    const commands = load(doc).split(/\r?\n/).filter(line =>
      /^(?:node scripts\/(?:ci-step-code|apply-step-code-desktop-patch|build|verify-background-desktop)\.mjs|corepack pnpm stage:runtime|git -C Step-Code checkout)/.test(line));
    assert.deepEqual(commands, ['node scripts/ci-step-code.mjs all', 'corepack pnpm stage:runtime --ci-default',
      'node scripts/build.mjs --ci-source', 'node scripts/verify-background-desktop.mjs'], `${doc} must use the selected Windows baseline`);
  }
  // The native guide explicitly targets Desktop 1.0.0, not a Windows-only promotion.
  assert.ok(load('docs/MACOS.md').replaceAll('\r\n', '\n').includes(`git -C Step-Code checkout --detach ${pins.v018}\n`
    + 'node scripts/apply-step-code-desktop-patch.mjs Step-Code patches/v018/step-code-desktop.patch'));
  const fetcher = load('scripts/ci-step-code.mjs');
  assert.match(fetcher, /readRuntimeBaseline\(defaultRuntimeBaseline\)/);
  assert.ok(fetcher.includes("new URL('./apply-step-code-desktop-patch.mjs', import.meta.url)"));
  assert.ok(fetcher.includes('new URL(`../${patchFile}`, import.meta.url)'), 'Use the patch entry from the selected pin');
  const windows = load('.github/workflows/windows-integration.yml');
  assert.match(windows, /^ +corepack pnpm stage:runtime --ci-default\r?$[\s\S]*?^ +node \.\.\/scripts\/ci-runtime-tasks\.mjs --ci\r?$[\s\S]*?^ +corepack pnpm build --ci-source\r?$/m,
    'Windows CI must stage the default before task checks and the source build');
  for (const operation of ['fetch', 'patch']) assert.ok(windows.includes(`node scripts/ci-step-code.mjs ${operation}`));
  assert.match(windows, /^ +corepack pnpm build --ci-source\r?$[\s\S]*?^ +node scripts\/package-verification\.mjs \$package --dir\r?$[\s\S]*?^ +node scripts\/verify-v018-process-electron\.mjs --resident\r?$[\s\S]*?CI_COLD_SUBMISSION_EXE: \$\{\{ steps\.cold_submission_package\.outputs\.exe \}\}/m,
    'Windows sessions must check the ordinary package and its Resident Jobs before Electron acceptance');
  assert.match(windows, /^ +node scripts\/verify-v018-process-electron\.mjs --resident\r?\n +if \(\$LASTEXITCODE -ne 0\).*?\r?\n +node scripts\/verify-v018-process-electron\.mjs --legacy\r?\n +if \(\$LASTEXITCODE -ne 0\) \{ throw/m,
    'Both packaged execution routes must block Windows acceptance on failure');
  assert.match(windows, /^ +node scripts\/verify-first-run\.mjs --resident-default\r?\n +if \(\$LASTEXITCODE -ne 0\) \{ throw/m,
    'The ordinary package must verify new and existing profile defaults');
  for (const command of [
    'node scripts/verify-resident-plugin-host-electron.mjs',
    'node scripts/verify-resident-plugin-host-electron.mjs --legacy-control',
    'node scripts/verify-playwright-preview.mjs --child-resident',
    'node scripts/verify-playwright-preview.mjs --child-legacy',
  ]) {
    assert.match(windows, new RegExp(`^ +${command.replace('.mjs', '\\.mjs')}\\r?\\n +if \\(\\$LASTEXITCODE -ne 0\\) \\{ throw`, 'm'),
      'Packaged plugins and child previews must pass in both execution modes');
  }
  assert.doesNotMatch(windows, /all v018-resident|--resident-candidate|DESKTOP_VERIFY_RUNTIME\s*=/,
    'Windows sessions must not substitute a preview runtime');
  const legacy = load('.github/workflows/public-step-code-candidate.yml');
  assert.match(legacy, /ci-step-code\.mjs all v018-resident\s+else\s+node scripts\/ci-step-code\.mjs all v018\s+fi/);
  const rehearsal = load('.github/workflows/runtime-v030-candidate.yml').replaceAll('\r\n', '\n');
  const candidate = JSON.parse(load('patches/v030-candidate/manifest.json'));
  const guide = load('patches/v030-candidate/README.md');
  for (const key of ['commit', 'tree']) {
    assert.match(candidate[key], /^[a-f0-9]{40}$/);
    assert.ok(guide.includes(candidate[key]), `Document the exact candidate ${key}`);
  }
  for (const name of ['v018', 'v030-candidate'])
    assert.ok(rehearsal.includes(`node scripts/ci-step-code.mjs all ${name} `));
  assert.ok(rehearsal.includes('DESKTOP_RUNTIME_BASELINE: v030-candidate\n'));
  assert.ok(rehearsal.includes('node scripts/stage-runtime.mjs --rollback-v018 "$env:RUNNER_TEMP/control" "$env:RUNNER_TEMP/rollback/runtime"'));
  assert.ok(rehearsal.includes('node scripts/ci-runtime-upstream.mjs '));
  assert.ok(rehearsal.includes('node scripts/ci-runtime-candidate.mjs '));
  assert.ok(rehearsal.includes('node scripts/ci-runtime-probes.mjs '));
  assert.equal(JSON.parse(load('Desktop/package.json')).scripts.package,
    'pnpm build && pnpm stage:runtime && node scripts/release-runtime.mjs');
  const installer = load('Desktop/scripts/release-runtime.mjs');
  assert.ok(installer.includes("Platform.WINDOWS.createTarget('nsis', Arch.x64)"));
  assert.ok(installer.includes('await buildWindowsInstaller({ runtime, metadata, projectDir: resolve('));
  assert.ok(installer.includes('await checkEmbeddedPayload(installer, output, sevenZip, hashes)'));
  assert.ok(installer.includes('proof ? await checkProcessIsolation(app, proof, hashes) : undefined'));
  assert.ok(load('Desktop/scripts/package-verification.mjs').includes('await buildWindowsInstaller({ runtime, metadata, projectDir: stage'));
  const macos = load('.github/actions/setup-macos/action.yml');
  assert.match(macos, /run: node scripts\/ci-step-code\.mjs/);
  for (const build of [windows, macos]) {
    assert.match(build, /corepack pnpm build:offline\b/);
    assert.match(build, /^ +corepack pnpm stage:runtime --ci-default\r?$/m);
  }
  for (const path of ['.github/workflows/macos-integration.yml', '.github/workflows/macos-acceptance.yml'])
    assert.match(load(path), /uses: \.\/\.github\/actions\/setup-macos/, `${path} must use the native build action`);
}

export function validateAddedLines(diff) {
  assert.doesNotMatch(diff, /^\+(?:<{7}|={7}|>{7}|\|{7})(?: |$)/m, 'Added conflict marker');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  validateDocumentation();
  const { BASE_SHA, HEAD_SHA } = process.env;
  if (BASE_SHA !== undefined || HEAD_SHA !== undefined) {
    assert.ok([BASE_SHA, HEAD_SHA].every(sha => /^[a-f0-9]{40}$/.test(sha ?? '')), 'Invalid documentation diff inputs');
    const range = `${BASE_SHA}...${HEAD_SHA}`;
    execFileSync('git', ['diff', '--check', range], { cwd: root, stdio: 'inherit' });
    validateAddedLines(execFileSync('git', ['diff', '--no-ext-diff', '--unified=0', range], { cwd: root, encoding: 'utf8' }));
  }
  console.log('Documentation pin, patch instructions and added-line checks passed.');
}
