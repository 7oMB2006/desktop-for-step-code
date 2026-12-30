import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import test from 'node:test';
import { acceptanceContract } from '../electron/acceptance-mode.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { windowsDefaultRuntimeBaseline, rollbackRuntimeBaseline } from '../scripts/runtime-baseline.mjs';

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
      'scripts/verification-artifacts.mjs', 'scripts/release-runtime.mjs', 'scripts/test-profile.mjs', 'electron/acceptance-mode.mjs']) {
      const bytes = await readFile(new URL(`../${path}`, import.meta.url));
      // The tiny stock and Resident fixtures implement the v018 layout, not the layered release.
      await file(join(desktop, path), path === 'scripts/runtime-baseline.mjs'
        ? bytes.toString().replace(`windowsDefaultRuntimeBaseline = '${windowsDefaultRuntimeBaseline}'`, `windowsDefaultRuntimeBaseline = '${rollbackRuntimeBaseline}'`)
        : bytes);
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
    const basePath = join(repository, 'patches', rollbackRuntimeBaseline);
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
    env: { ...process.env, DESKTOP_RUNTIME_BASELINE: rollbackRuntimeBaseline, DESKTOP_VERIFY_RUNTIME: undefined, ...overrides },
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

test('evaluation packaging refuses implicit selection, installer, daily authorization and a changed payload', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const env = { DESKTOP_RUNTIME_BASELINE: 'public-ed1d6c0', DESKTOP_VERIFY_RUNTIME: value.runtime };
    const flags = ['--dir', '--runtime-evaluation'];
    await rejectedBeforeOutput(value, output, /explicit Windows x64 evaluation/, ['--dir'], env);
    await rejectedBeforeOutput(value, output, /Select the public runtime/, flags);
    await rejectedBeforeOutput(value, output, /requires --dir/, ['--runtime-evaluation'], env);
    await rejectedBeforeOutput(value, output, /without --resident-candidate/, [...flags, '--resident-candidate'], env);
    if (process.arch !== 'x64') return;
    const dir = join(dirname(value.desktop), 'patches', env.DESKTOP_RUNTIME_BASELINE);
    await mkdir(dir, { recursive: true });
    const patchFile = 'fixture.patch';
    await writeFile(join(dir, patchFile), 'fixture');
    const pin = { upstreamCommit: 'fixture-pinned-commit', patchFile, patchSha256: sha256('fixture'),
      pluginBridge: { patchedTree: 'tree' }, lockfileSha256: sha256('lock'), evaluationPatchIds: ['fixture-base'] };
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(pin));
    await writeFile(join(dir, 'sources.json'), JSON.stringify({ patchedSources: { 'fixture/source.ts': 'fixture-source-hash' } }));
    const path = join(value.runtime, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...manifest, evaluationOnly: true, upstreamCommits: [], node: 'v24.16.0', tree: 'tree',
      lockfileSha256: pin.lockfileSha256, patchSha256: { [patchFile]: pin.patchSha256 }, payloadSha256: sha256('wrong') }));
    await rejectedBeforeOutput(value, output, /Staged evaluation payload changed/, flags, env);
    await writeFile(join(dir, patchFile), 'changed');
    await rejectedBeforeOutput(value, output, /Unexpected bytes: fixture.patch/, flags, env);
  }));

test('dedicated runtime cannot use another package mode or consume unreviewed source inputs', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const env = { DESKTOP_RUNTIME_BASELINE: 'v030-candidate', DESKTOP_VERIFY_RUNTIME: value.runtime };
    const flags = ['--dir', '--runtime-candidate'];
    await rejectedBeforeOutput(value, output, /explicit Windows x64 candidate/, ['--dir'], env);
    await rejectedBeforeOutput(value, output, /explicit Windows x64 candidate/, ['--dir', '--runtime-evaluation'], env);
    await rejectedBeforeOutput(value, output, /Select the dedicated runtime candidate/, flags);
    for (const args of [['--runtime-candidate'], [...flags, '--resident-candidate'], [...flags, '--runtime-evaluation']])
      await rejectedBeforeOutput(value, output, /Runtime candidate requires --dir/, args, env);
    if (process.arch !== 'x64') return;
    const patches = join(dirname(value.desktop), 'patches');
    const dir = join(patches, 'public-ed1d6c0');
    const reviewed = join(patches, env.DESKTOP_RUNTIME_BASELINE);
    await mkdir(dir);
    await mkdir(reviewed);
    const patchIds = ['desktop-background-task-rpc-v1', 'desktop-task-resources-v1', 'desktop-cli-task-jobs-v1'];
    const pin = JSON.stringify({ upstreamCommit: 'fixture-pinned-commit', pluginBridge: { patchedTree: 'tree' },
      evaluationPatchIds: [...patchIds, 'desktop-resident-executor-v1'], patchFile: 'test.patch', patchSha256: sha256('patch') });
    await writeFile(join(dir, 'test.patch'), 'patch');
    await writeFile(join(dir, 'manifest.json'), pin);
    await writeFile(join(dir, 'sources.json'), '{}');
    const approved = { commit: 'fixture-pinned-commit', tree: 'tree', patchIds,
      sourceManifestSha256: sha256(pin), sourcesSha256: sha256('{}') };
    const selection = join(reviewed, 'manifest.json');
    for (const ids of [patchIds.slice(1), [...patchIds, patchIds[0]], [...patchIds, 'desktop-resident-executor-v1']]) {
      await writeFile(selection, JSON.stringify({ ...approved, patchIds: ids }));
      await rejectedBeforeOutput(value, output, /Invalid dedicated runtime candidate capabilities/, flags, env);
    }
    await writeFile(selection, JSON.stringify(approved));
    await rejectedBeforeOutput(value, output, /Unexpected runtime candidate status/, flags, env);
    const path = join(value.runtime, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...manifest, evaluationOnly: true, runtimeCandidate: env.DESKTOP_RUNTIME_BASELINE }));
    await rejectedBeforeOutput(value, output, /Unexpected runtime evaluation status/, flags, env);
    await writeFile(join(dir, 'sources.json'), '{"modified":true}');
    await rejectedBeforeOutput(value, output, /differ from the reviewed runtime candidate/, flags, env);
    await writeFile(join(dir, 'sources.json'), '{}');
    await writeFile(join(dir, 'manifest.json'), pin + '\n');
    await rejectedBeforeOutput(value, output, /differ from the reviewed runtime candidate/, flags, env);
  }));

test('v030 staging and rehearsal flags never authorize an installer', windowsOnly,
  () => fixture(async value => {
    const output = join(value.root, 'verification-output');
    const env = { DESKTOP_RUNTIME_BASELINE: 'v030', DESKTOP_VERIFY_RUNTIME: value.runtime };
    await rejectedBeforeOutput(value, output, /explicit Windows x64 release rehearsal/, [], env);
    for (const flags of [[], ['--dir', '--runtime-candidate'], ['--dir', '--resident-candidate'], ['--dir', '--runtime-evaluation']])
      await rejectedBeforeOutput(value, output, /Release rehearsal requires --dir/, ['--rehearse-v030', ...flags], env);
    const file = join(value.runtime, 'manifest.json');
    const original = JSON.parse(await readFile(file, 'utf8'));
    for (const extra of [{ runtimeRelease: 'v030' }, { releaseRehearsal: true }]) {
      await writeFile(file, JSON.stringify({ ...original, ...extra }));
      await rejectedBeforeOutput(value, output, /Unexpected Windows release status|Unexpected release rehearsal status/);
    }
  }));

test('process rehearsal rejects candidate, shipping and redirected receipts before launching Electron', windowsOnly,
  () => fixture(async ({ root, desktop }) => {
    const executable = 'win-unpacked/Desktop for Step Code.exe';
    for (const receipt of [
      { executable, runtimeCandidate: { baseline: 'v030-candidate' } },
      { executable, runtimeRelease: { baseline: 'v030' } },
      { executable: '../other.exe', runtimeRelease: { baseline: 'v030', rehearsal: true } },
    ]) {
      await writeFile(join(root, 'package-integrity.json'), JSON.stringify(receipt));
      const probe = spawnSync(process.execPath, ['scripts/release-runtime.mjs', '--check-rehearsal', root],
        { cwd: desktop, windowsHide: true, encoding: 'utf8' });
      assert.ifError(probe.error);
      assert.equal(probe.status, 1);
      assert.match(probe.stderr, receipt.executable === executable ? /Expected a rehearsal receipt/ : /other\.exe/);
      await assert.rejects(lstat(join(root, 'process-isolation.json')), { code: 'ENOENT' });
    }
  }));

test('a simulated future Windows default admits only the independently pinned release, never its rehearsal',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' || process.version !== 'v24.16.0' },
  () => fixture(async value => {
    // Only the disposable selector changes. No Electron, compiler or installer is invoked.
    const selector = join(value.desktop, 'scripts/runtime-baseline.mjs');
    const source = await readFile(selector, 'utf8');
    await writeFile(selector, source.replace("windowsDefaultRuntimeBaseline = 'v018'", "windowsDefaultRuntimeBaseline = 'v030'"));
    await writeFile(join(value.desktop, 'scripts/acceptance-runtime-pin.mjs'),
      await readFile(new URL('../scripts/acceptance-runtime-pin.mjs', import.meta.url)));
    const asar = join(value.desktop, 'node_modules/@electron/asar');
    await mkdir(asar, { recursive: true });
    await writeFile(join(asar, 'index.js'), `exports.extractFile = path => require('node:fs').readFileSync(path);`);
    await mkdir(join(value.desktop, 'tests/fixtures'), { recursive: true });
    await writeFile(join(value.desktop, 'tests/fixtures/public-evaluation.ts'),
      await readFile(new URL('./fixtures/public-evaluation.ts', import.meta.url)));
    const patches = join(dirname(value.desktop), 'patches');
    const pin = JSON.parse(await readFile(new URL('../../patches/public-ed1d6c0/manifest.json', import.meta.url), 'utf8'));
    const layers = [pin, ...Object.values(pin).filter((item: any) => item?.patchFile)];
    for (const path of ['v030/manifest.json', 'v030/desktop-personal-policy.patch', 'v030/desktop-project-memory.patch', 'v030/desktop-session-images.patch',
      'v030/desktop-prompt-undo.patch', 'v030/desktop-resident-child-cwd.patch',
      'public-ed1d6c0/manifest.json', 'public-ed1d6c0/sources.json',
      ...layers.map(layer => `public-ed1d6c0/${layer.patchFile}`)]) {
      await mkdir(dirname(join(patches, path)), { recursive: true });
      await writeFile(join(patches, path), await readFile(new URL(`../../patches/${path}`, import.meta.url)));
    }
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { join } from 'node:path';
      import { writeFile } from 'node:fs/promises';
      import { readRuntimeBaseline } from './scripts/runtime-baseline.mjs';
      import { checkInstallerRuntime, checkWindowsRuntime } from './scripts/release-runtime.mjs';
      import { readAcceptanceRuntime } from './scripts/acceptance-runtime-pin.mjs';
      import { usesPublicProtocol } from './tests/fixtures/public-evaluation.ts';
      import { sha256, sha256File, sha256Tree } from './scripts/verification-artifacts.mjs';
      const root = process.argv[1];
      const { manifest: pin } = await readRuntimeBaseline('v030');
      const entry = 'step/dist/bundle/step.js';
      const file = join(root, 'manifest.json');
      const save = value => writeFile(file, JSON.stringify(value));
      const staged = { runtimeRelease: 'v030', commit: pin.commit, tree: pin.tree, patchSha256: pin.patches,
        lockfileSha256: pin.lockfileSha256, upstreamCommits: [], patches: pin.patchIds, patchedSourceHashes: pin.patchedSources,
        platform: 'win32', arch: 'x64', entry, node: process.version };
      // The fixture's tiny node.exe stands in for the staging Node; it is never run.
      Object.defineProperty(process, 'execPath', { value: join(root, 'node/node.exe') });
      await writeFile(join(root, 'step/dist/bundle/index.js'), 'sdk');
      for (const [name, field] of Object.entries({
        'node/node.exe': 'nodeSha256', 'windows-hook-job.exe': 'windowsHookJobSha256',
        'windows-worker-read.exe': 'windowsWorkerReadSha256', 'windows-worker-edit.exe': 'windowsWorkerEditSha256',
        'worker-restricted.mjs': 'workerRestrictedSha256', 'worker-cases.cjs': 'workerCasesSha256',
        'windows-resident-job.exe': 'windowsResidentJobSha256', 'windows-task-resources.exe': 'taskResourceHelperSha256',
      })) {
        await writeFile(join(root, name), name);
        staged[field] = sha256(name);
      }
      staged.payloadSha256 = await sha256Tree(root, { excludeManifest: true });
      await save(staged);
      const proof = await checkInstallerRuntime(root, {});
      assert.deepEqual(await readAcceptanceRuntime(root), staged);
      const packaged = () => readAcceptanceRuntime(root, 'fixture.exe');
      const rejected = /Use the ordinary staged v030 runtime/;
      for (const metadata of [{}, { dfscRuntimeRelease: { ...proof, rehearsal: true } },
        { dfscRuntimeRelease: proof, dfscRuntimeCandidate: {} }, { dfscRuntimeRelease: proof }]) {
        await writeFile(join(root, '../app.asar'), JSON.stringify(metadata));
        if (metadata.dfscRuntimeRelease === proof && !metadata.dfscRuntimeCandidate)
          assert.deepEqual(await packaged(), staged);
        else await assert.rejects(packaged(), rejected);
      }
      assert.equal(await usesPublicProtocol(root, {}), true);
      await assert.rejects(usesPublicProtocol(root, { DFSC_TEST_RELEASE_REHEARSAL: '1' }));
      await assert.rejects(usesPublicProtocol(root, { DFSC_TEST_RUNTIME_CANDIDATE: '1' }));
      assert.deepEqual(proof, { baseline: 'v030', manifestSha256: await sha256File(file), entrySha256: await sha256File(join(root, entry)) });
      await assert.rejects(checkInstallerRuntime(root, { dfscRuntimeRelease: proof }), /Unexpected installer metadata/);
      await assert.rejects(checkInstallerRuntime(root, { dfscSshPreview: true }), /Unexpected installer metadata/);
      await save({ ...staged, releaseRehearsal: true });
      await assert.rejects(usesPublicProtocol(root, {}));
      assert.equal(await usesPublicProtocol(root, { DFSC_TEST_RELEASE_REHEARSAL: '1' }), true);
      assert.equal((await checkWindowsRuntime(root, 'v030', { releaseRehearsal: true })).rehearsal, true);
      await assert.rejects(checkInstallerRuntime(root, {}), assert.AssertionError);
      for (const extra of [{ runtimeRelease: undefined }, { runtimeCandidate: 'v030-candidate' }, { evaluationOnly: true },
        { tree: 'other' }, { lockfileSha256: 'other' }, { patchSha256: {} }, { patchedSourceHashes: {} },
        { patches: [...pin.patchIds, 'desktop-resident-executor-v1'] }, { windowsResidentJobSha256: 'wrong' },
        { taskResourceHelperSha256: 'wrong' }]) {
        await save({ ...staged, ...extra });
        await assert.rejects(checkInstallerRuntime(root, {}), assert.AssertionError);
        await assert.rejects(readAcceptanceRuntime(root), rejected);
      }
      await save(staged);
      await writeFile(join(root, entry), 'changed');
      await assert.rejects(checkInstallerRuntime(root, {}), /payload changed/);
      await assert.rejects(packaged(), rejected);
    `, value.runtime], { cwd: value.desktop, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, DESKTOP_RUNTIME_BASELINE: undefined } });
    assert.ifError(probe.error);
    assert.equal(probe.status, 0, probe.stderr);
  }));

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

test('Windows installers reject mixed preview resources even with the default commit and patch inventory', windowsOnly,
  () => fixture(async value => {
    const file = join(value.runtime, 'manifest.json');
    const original = JSON.parse(await readFile(file, 'utf8'));
    const output = join(value.root, 'installer');
    for (const field of ['dailyCandidate', 'tree', 'patchedTree', 'patchSha256', 'taskResourceHelperSha256', 'windowsResidentJobSha256']) {
      await writeFile(file, JSON.stringify({ ...original, [field]: false }));
      await rejectedBeforeOutput(value, output, new RegExp(`Unexpected ${field} in the Windows release runtime`));
    }
    await writeFile(file, JSON.stringify(original));
    await writeFile(join(value.runtime, 'windows-task-resources.exe'), 'Unexpected candidate helper');
    await rejectedBeforeOutput(value, output, /Unexpected Windows helper: windows-task-resources.exe/);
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
