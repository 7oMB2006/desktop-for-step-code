import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import test from 'node:test';
import { acceptanceContract } from '../electron/acceptance-mode.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { defaultRuntimeBaseline } from '../scripts/runtime-baseline.mjs';

const copiedHelpers = ['admin.mjs', 'windows-runtime-job.ps1', 'capability-admin.mjs', 'capability-failure.mjs',
  'marketplace-refresh.mjs', 'capability-settings.mjs', 'plugin-files.mjs', 'plugin-read-scope.mjs', 'plugin-release.mjs',
  'plugin-hooks.mjs', 'hooks-schema.mjs', 'hook-runtime-schema.mjs',
  'theme-composition.mjs', 'plugin-update.mjs', 'plugin-schema-update.mjs', 'plugin-configuration.mjs',
  'session-import.mjs', 'session-history.mjs', 'session-search.mjs', 'steppage-config.mjs', 'usage-overview.mjs',
  'usage-ledger.cjs', 'usage-ledger-overview.mjs',
  'desktop-sessions.mjs', 'desktop-remote.mjs', 'desktop-web-search.mjs', 'native-step-search.mjs', 'subagent-definitions.mjs',
  'runtime-compile-cache.mjs', 'remote-channel.mjs',
  'remote-channel-core.mjs', 'remote-media-channel.mjs', 'remote-card.mjs', 'remote-form.mjs'];
const bundledHelpers = ['account-refresh.mjs', 'compaction-configuration.mjs', 'project-instructions.mjs', 'remote-markdown.mjs',
  'session-reading-worker.mjs', 'session-import-sources.mjs'];
const hookJob = 'windows-hook-job.exe';
const residentJob = 'windows-resident-job.exe';
const residentBaseline = 'v018-resident';
const candidateFlags = ['--dir', '--resident-candidate'];
const launchers = ['launch-resident-verification.ps1', 'allocate-resident-verification-profile.mjs', 'test-profile.mjs'];
const windowsOnly = { skip: process.platform !== 'win32' };
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

type Fixture = { root: string; desktop: string; script: string; runtime: string; terminal: string; electron: string };
type FixtureOptions = { missing?: string; resident?: boolean; metadata?: Record<string, unknown>; fakeBuilder?: boolean };

async function fixture(action: (value: Fixture) => Promise<void>,
  { missing, resident, metadata, fakeBuilder }: FixtureOptions = {}) {
  const owned = await mkdtemp(join(tmpdir(), 'desktop-package-preflight-'));
  const root = await realpath(owned);
  const repository = join(root, 'checkout'), desktop = join(repository, 'Desktop');
  const runtime = join(root, 'shared-runtime'), terminal = join(root, 'shared-terminal');
  const electron = join(root, 'shared-electron');
  const file = async (path: string, content: string | Uint8Array) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  try {
    const script = join(desktop, 'scripts/package-verification.mjs');
    for (const path of ['scripts/package-verification.mjs', 'scripts/runtime-baseline.mjs',
      'scripts/verification-artifacts.mjs', 'electron/acceptance-mode.mjs']) {
      await file(join(desktop, path), await readFile(new URL(`../${path}`, import.meta.url)));
    }
    for (const path of [runtime, terminal, electron, join(desktop, 'node_modules/electron')])
      await mkdir(path, { recursive: true });
    await symlink(runtime, join(desktop, 'runtime'), 'junction');
    await symlink(terminal, join(desktop, 'terminal-runtime'), 'junction');
    await symlink(electron, join(desktop, 'node_modules/electron/dist'), 'junction');
    const node = 'Synthetic fixture bytes, never executed.';
    const hookLauncher = 'Synthetic launcher bytes, never executed.';
    const residentLauncher = 'Synthetic resident launcher bytes, never executed.';
    await file(join(runtime, 'node/node.exe'), node);
    if (missing !== hookJob) await file(join(runtime, hookJob), hookLauncher);
    const patchedSources = { 'fixture/source.ts': 'fixture-source-hash' };
    const commit = 'fixture-pinned-commit';
    const patchIds = ['fixture-base'];
    const basePath = join(repository, 'patches', defaultRuntimeBaseline);
    await file(join(basePath, 'manifest.json'), JSON.stringify({ commit, patchedSources, patchIds }));
    const overlaySources = { 'fixture/resident.ts': 'fixture-resident-hash' };
    const entry = 'step/dist/bundle/step.js';
    await file(join(runtime, entry), '// Synthetic Step Code bundle, never executed.\n');
    if (resident) {
      await file(join(basePath, 'resident-executor.json'), JSON.stringify({
        commit, patch: 'fixture-resident-patch-hash', patchedSources: overlaySources,
      }));
      if (missing !== residentJob) await file(join(runtime, residentJob), residentLauncher);
    }
    await file(join(runtime, 'manifest.json'), JSON.stringify({
      commit, platform: 'win32', arch: 'x64', entry,
      patchedSourceHashes: resident ? { ...patchedSources, ...overlaySources } : patchedSources,
      patches: resident ? [...patchIds, 'desktop-resident-executor-v1'] : patchIds,
      nodeSha256: sha256(node), windowsHookJobSha256: sha256(hookLauncher),
      ...(resident ? { windowsResidentJobSha256: sha256(residentLauncher) } : {}),
    }));
    for (const name of copiedHelpers) {
      const content = `// Synthetic copied helper: ${name}\n`;
      await file(join(desktop, 'electron', name), content);
      if (name !== missing) await file(join(runtime, name), content);
    }
    for (const name of bundledHelpers)
      if (name !== missing) await file(join(runtime, name), `// Synthetic bundled helper: ${name}\n`);
    await file(join(desktop, 'package.json'), JSON.stringify({
      name: 'desktop-package-test', version: '1.0.0', main: 'dist/main.cjs', devDependencies: { electron: '0.0.0' },
      build: { extraResources: [], publish: { provider: 'generic', url: 'https://fixture.invalid' } }, ...metadata,
    }));
    if (fakeBuilder) {
      await mkdir(join(desktop, 'build'));
      await file(join(desktop, 'dist/main.cjs'), `const contract = "${acceptanceContract}";\n`);
      for (const name of launchers) await file(join(desktop, 'scripts', name), '// Fixture launcher, never executed.\n');
      await file(join(desktop, 'node_modules/@electron/asar/index.js'), `
        const { readFileSync } = require('node:fs');
        exports.extractFile = (path, name) => {
          const entries = JSON.parse(readFileSync(path));
          const bytes = entries[name.split(require('node:path').sep).join('/')];
          if (bytes === undefined) throw new Error('Unknown fixture archive entry: ' + name);
          return Buffer.from(bytes, 'base64');
        };
      `);
      await file(join(desktop, 'node_modules/electron-builder/index.js'), `
        const assert = require('node:assert/strict');
        const { cp, mkdir, readFile, realpath, writeFile } = require('node:fs/promises');
        const { join } = require('node:path');
        exports.Arch = { x64: 'x64' };
        exports.Platform = { WINDOWS: { createTarget: (...args) => args } };
        exports.build = async ({ projectDir, targets, config, publish }) => {
          assert.deepEqual(targets, ['dir', 'x64']);
          assert.equal(publish, 'never');
          const bytes = await readFile(join(projectDir, 'package.json'));
          const metadata = JSON.parse(bytes);
          if (metadata.dfscResidentCandidate) assert.equal(config.publish, null);
          const app = join(config.directories.output, 'win-unpacked');
          const resources = join(app, 'resources');
          await mkdir(resources, { recursive: true });
          await cp(await realpath(join(projectDir, 'runtime')), join(resources, 'runtime'), { recursive: true });
          if (process.env.DFSC_FIXTURE_MUTATION === 'runtime')
            await writeFile(join(resources, 'runtime', 'untracked-fixture-resource'), 'Unexpected packaged content');
          const entry = process.env.DFSC_FIXTURE_MUTATION === 'acceptance'
            ? Buffer.from('// Legacy app without the acceptance contract.')
            : await readFile(join(projectDir, metadata.main));
          await writeFile(join(resources, 'app.asar'), JSON.stringify({
            'package.json': bytes.toString('base64'), [metadata.main]: entry.toString('base64'),
          }));
          await writeFile(join(app, 'Desktop for Step Code.exe'), 'Fixture executable, never executed.');
        };
      `);
    }
    if (resident || fakeBuilder) {
      const git = (...args: string[]) => execFileSync('git', ['-C', repository,
        '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
        '-c', 'core.hooksPath=fixture-disabled-hooks', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe', windowsHide: true });
      git('init', '-q');
      git('add', '--', 'Desktop/scripts', 'Desktop/electron', 'Desktop/package.json', 'patches');
      git('commit', '-qm', 'Synthetic resident packaging fixture');
    }
    await action({ root, desktop, script, runtime, terminal, electron });
  } finally { await removeTestProfile(owned); }
}

function invokePackage(value: Fixture, output: string, args: string[] = [], overrides: NodeJS.ProcessEnv = {}) {
  const withinOwned = relative(value.root, output);
  assert.ok(withinOwned && !withinOwned.startsWith('..') && !isAbsolute(withinOwned),
    'The fixture must never pass real package input paths to the CLI');
  return spawnSync(process.execPath, [value.script, output, ...args], {
    encoding: 'utf8', timeout: 15000, windowsHide: true,
    env: { ...process.env, DESKTOP_RUNTIME_BASELINE: defaultRuntimeBaseline, DESKTOP_VERIFY_RUNTIME: undefined, ...overrides },
  });
}

const residentEnv = (value: Fixture) => ({ DESKTOP_RUNTIME_BASELINE: residentBaseline, DESKTOP_VERIFY_RUNTIME: value.runtime });

async function rejectedBeforeOutput(value: Fixture, output: string, expected: RegExp,
  args: string[] = [], overrides: NodeJS.ProcessEnv = {}) {
  const result = invokePackage(value, output, args, overrides);
  assert.ifError(result.error);
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(result.signal, null);
  assert.match(result.stderr, expected);
  await assert.rejects(lstat(output), { code: 'ENOENT' },
    'Preflight must fail before mkdir(output), staging or electron-builder');
  return result.stderr;
}

for (const input of ['runtime', 'terminal', 'electron'] as const) {
  test(`package preflight rejects output inside the external ${input} input`, windowsOnly,
    () => fixture(async value => {
      const output = join(value[input], 'verification-output');
      await rejectedBeforeOutput(value, output, /Output must not overlap shared package inputs/);
    }));
}

for (const name of [...copiedHelpers, ...bundledHelpers, hookJob]) {
  test(`package preflight rejects missing required helper ${name} before creating output`, windowsOnly,
    () => fixture(async value => {
      const stderr = await rejectedBeforeOutput(value, join(value.root, 'verification-output'), /ENOENT/);
      assert.ok(stderr.includes(name), 'The rejected helper is identified in the fixture failure');
    }, { missing: name }));
}

test('package preflight rejects a copied helper that differs from the checkout', windowsOnly,
  () => fixture(async value => {
    await writeFile(join(value.runtime, 'marketplace-refresh.mjs'), '// Different fixture bytes\n');
    await rejectedBeforeOutput(value, join(value.root, 'verification-output'),
      /Runtime helper must match this checkout: marketplace-refresh\.mjs/);
  }));

test('package preflight rejects empty bundled helpers before creating output', windowsOnly,
  () => fixture(async value => {
    await writeFile(join(value.runtime, 'remote-markdown.mjs'), '');
    await rejectedBeforeOutput(value, join(value.root, 'verification-output'),
      /Missing bundled runtime helper: remote-markdown\.mjs/);
  }));

test('package preflight rejects a staged Windows hook job that differs from the runtime manifest', windowsOnly,
  () => fixture(async value => {
    await writeFile(join(value.runtime, hookJob), 'Different staged launcher bytes.');
    await rejectedBeforeOutput(value, join(value.root, 'verification-output'),
      /Staged Windows hook job must match its runtime manifest/);
  }));

test('package preflight rejects unknown and repeated flags without writing outputs', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    for (const flags of [['--dir', '--unknown'], ['--dir', '--dir'], [...candidateFlags, '--resident-candidate']])
      await rejectedBeforeOutput(value, output, /followed by optional --dir and --resident-candidate/, flags);
  }));

test('a resident candidate must be unpacked and cannot use the stock runtime', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    await rejectedBeforeOutput(value, output, /requires --dir and cannot produce an installer/, ['--resident-candidate']);
    await rejectedBeforeOutput(value, output, /requires the v018-resident runtime baseline/, candidateFlags);
  }));

test('a resident candidate requires an explicit staged runtime and committed source', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    await rejectedBeforeOutput(value, output, /Pass DESKTOP_VERIFY_RUNTIME/, candidateFlags,
      { DESKTOP_RUNTIME_BASELINE: residentBaseline });
    await writeFile(join(value.desktop, 'package.json'), '{}\n');
    await rejectedBeforeOutput(value, output, /from a committed source tree/, candidateFlags, residentEnv(value));
  }, { resident: true }));

test('a resident candidate requires its Windows Job helper before creating output', windowsOnly,
  () => fixture(async value => {
    const stderr = await rejectedBeforeOutput(value, join(value.root, 'verification-output'), /ENOENT/,
      candidateFlags, residentEnv(value));
    assert.ok(stderr.includes(residentJob));
  }, { resident: true, missing: residentJob }));

test('a resident candidate rejects a staged helper inconsistent with its manifest or checkout', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    await writeFile(join(value.runtime, 'windows-runtime-job.ps1'), '// Not the committed runtime wrapper\n');
    await rejectedBeforeOutput(value, output, /Runtime helper must match this checkout: windows-runtime-job\.ps1/,
      candidateFlags, residentEnv(value));
    const wrapperName = 'electron/windows-runtime-job.ps1';
    await writeFile(join(value.runtime, 'windows-runtime-job.ps1'), await readFile(join(value.desktop, wrapperName)));
    await writeFile(join(value.runtime, residentJob), 'Not the manifested Windows Job helper.');
    await rejectedBeforeOutput(value, output, /Staged resident Job helper must match its runtime manifest/,
      candidateFlags, residentEnv(value));
  }, { resident: true }));

test('a resident candidate rejects unexpected entry paths and redirected runtime contents', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const path = join(value.runtime, 'manifest.json');
    const original = await readFile(path, 'utf8');
    await writeFile(path, JSON.stringify({ ...JSON.parse(original), entry: 'node/node.exe' }));
    await rejectedBeforeOutput(value, output, /requires the staged Step Code entry/, candidateFlags, residentEnv(value));
    await writeFile(path, original);
    await symlink(value.terminal, join(value.runtime, 'linked-dir'), 'junction');
    await rejectedBeforeOutput(value, output, /Unexpected artifact: linked-dir/, candidateFlags, residentEnv(value));
  }, { resident: true }));

test('package sources cannot inject resident candidate authorization', windowsOnly,
  () => fixture(async value => {
    await rejectedBeforeOutput(value, join(value.root, 'verification-output'),
      /Resident package metadata must be generated by the packager/, candidateFlags, residentEnv(value));
  }, { resident: true, metadata: { dfscResidentCandidate: {} } }));

test('SSH previews cannot produce installers or mix with resident candidates', windowsOnly,
  () => fixture(async value => {
    for (const flags of [['--ssh-preview'], [...candidateFlags, '--ssh-preview']])
      await rejectedBeforeOutput(value, join(value.root, 'verification-output'), /SSH preview requires --dir/, flags);
  }));

for (const mode of ['stock', 'preview', 'candidate', 'ssh']) {
  test(`packaging preserves the ${mode} metadata and launcher contract`, windowsOnly, () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const candidate = mode === 'candidate', preview = mode === 'preview';
    const result = invokePackage(value, output, candidate ? candidateFlags : mode === 'ssh' ? ['--dir', '--ssh-preview'] : ['--dir'],
      preview || candidate ? residentEnv(value) : {});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const resources = join(output, 'package/win-unpacked/resources');
    const archive = JSON.parse(await readFile(join(resources, 'app.asar'), 'utf8'));
    const metadata = JSON.parse(Buffer.from(archive['package.json'], 'base64').toString());
    const receipt = JSON.parse(await readFile(join(output, 'package-integrity.json'), 'utf8'));
    assert.equal(receipt.acceptanceContract, acceptanceContract);
    assert.equal(receipt.desktopFiles, 1);
    assert.equal(metadata.dfscResidentPreview, preview ? true : undefined);
    assert.equal(metadata.dfscSshPreview, mode === 'ssh' ? true : undefined);
    if (candidate) {
      const hashRuntime = async (path: string) => sha256(await readFile(join(resources, 'runtime', path)));
      const expected = {
        manifestSha256: await hashRuntime('manifest.json'),
        entrySha256: await hashRuntime('step/dist/bundle/step.js'),
        windowsRuntimeJobSha256: await hashRuntime('windows-runtime-job.ps1'),
      };
      assert.deepEqual(metadata.dfscResidentCandidate, expected);
      assert.deepEqual(receipt.residentCandidate, expected);
      assert.match(receipt.runtimeTreeSha256, /^[a-f0-9]{64}$/);
      const tamperedOutput = join(value.root, 'tampered-output');
      const tampered = invokePackage(value, tamperedOutput, candidateFlags,
        { ...residentEnv(value), DFSC_FIXTURE_MUTATION: 'runtime' });
      assert.ifError(tampered.error);
      assert.notEqual(tampered.status, 0);
      assert.match(tampered.stderr, /Packaged resident runtime must match the staged files/);
      await assert.rejects(lstat(join(tamperedOutput, 'package-integrity.json')), { code: 'ENOENT' });
    } else {
      assert.equal(metadata.dfscResidentCandidate, undefined);
      assert.equal(receipt.residentCandidate, undefined);
    }
    for (const launcher of launchers) {
      const path = join(output, launcher);
      if (preview) assert.equal(sha256(await readFile(path)), receipt.launcherFiles[launcher]);
      else await assert.rejects(lstat(path), { code: 'ENOENT' });
    }
  }, { resident: mode === 'preview' || mode === 'candidate', fakeBuilder: true }));
}

test('a packaged app without the acceptance contract cannot receive an integrity receipt', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const result = invokePackage(value, output, ['--dir'], { DFSC_FIXTURE_MUTATION: 'acceptance' });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.equal(result.signal, null);
    assert.match(result.stderr, /Packaged app must implement the desktop acceptance launch contract/);
    await assert.rejects(lstat(join(output, 'package-integrity.json')), { code: 'ENOENT' });
  }, { fakeBuilder: true }));
