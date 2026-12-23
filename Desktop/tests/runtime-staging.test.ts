import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('v0.1.8 pins the ordinary Desktop role discovery overlay', async () => {
  const root = resolve('../patches/v018');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const name = 'step-code-desktop-custom-subagents.patch';
  assert.ok(manifest.patchIds.includes('desktop-custom-subagents'));
  const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
  assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), manifest.patches[name]);
  for (const match of bytes.toString().matchAll(/^\+\+\+ b\/(.+)$/gm)) {
    assert.match(manifest.sources[match[1]], /^[0-9a-f]{40}$/);
    assert.match(manifest.patchedSources[match[1]], /^[0-9a-f]{40}$/);
    assert.notEqual(manifest.sources[match[1]], manifest.patchedSources[match[1]]);
  }
  assert.match(await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8'), /cp\('electron\/subagent-definitions\.mjs'/);
});

test('v0.1.8 exact-turn stop is pinned after the shared patches and before the resident overlay', async () => {
  const root = resolve('../patches/v018');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const overlay = JSON.parse(await readFile(join(root, 'resident-executor.json'), 'utf8'));
  const name = 'step-code-desktop-web-takeover.patch';
  const readPatch = async (file: string, expected: string) => {
    const text = (await readFile(join(root, file), 'utf8')).replace(/\r\n/g, '\n');
    const bytes = Buffer.from(text);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), expected, file);
    return text;
  };
  assert.ok(Object.hasOwn(manifest.patches, name));
  assert.ok(manifest.patchIds.includes('desktop-web-takeover'));
  assert.equal(overlay.commit, manifest.commit);
  const sharedPatch = await readPatch(name, manifest.patches[name]);
  const policy = 'step-code-desktop-personal-policy.patch';
  const policyPatch = await readPatch(policy, manifest.patches[policy]);
  assert.ok(Object.keys(manifest.patches).indexOf(name) < Object.keys(manifest.patches).indexOf(policy));
  const residentPatch = await readPatch('step-code-desktop-resident.patch', overlay.patch);
  const files = ['rpc-mode.ts', 'rpc-types.ts'].map(file => `packages/coding-agent/src/modes/rpc/${file}`);
  assert.deepEqual([...sharedPatch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1]), files);
  for (const file of files) {
    const preimage = manifest.patchedSources[file];
    const postimage = overlay.patchedSources[file];
    assert.match(preimage, /^[a-f0-9]{40}$/);
    assert.match(postimage, /^[a-f0-9]{40}$/);
    assert.notEqual(preimage, postimage);
    const index = sharedPatch.split(`diff --git a/${file} b/${file}\n`)[1]?.split('\n', 1)[0] ?? '';
    if (file.endsWith('/rpc-mode.ts')) {
      const takeoverOutput = '44e6b25c7886c7b0947cc666c4f1b241ca54eedd';
      assert.match(index, new RegExp(`^index [a-f0-9]{40}\\.\\.${takeoverOutput} 100644$`));
      assert.ok(policyPatch.includes(`diff --git a/${file} b/${file}\nindex ${takeoverOutput}..${preimage} 100644\n`));
    } else {
      assert.match(index, new RegExp(`^index [a-f0-9]{40}\\.\\.${preimage} 100644$`));
    }
    assert.ok(residentPatch.includes(`diff --git a/${file} b/${file}\nindex ${preimage}..${postimage} 100644\n`));
  }
  if (process.platform === 'win32' && process.arch === 'x64') {
    const { manifest: resident } = await (await import('../scripts/runtime-baseline.mjs')).readRuntimeBaseline('v018-resident');
    assert.ok(resident.patchIds?.includes('desktop-web-takeover'));
    assert.ok(resident.patchIds?.includes('desktop-personal-policy'));
    assert.ok(Object.keys(resident.patches).indexOf(policy) < Object.keys(resident.patches).indexOf('step-code-desktop-resident.patch'));
    assert.ok(Object.keys(resident.patches).indexOf(name) < Object.keys(resident.patches).indexOf('step-code-desktop-resident.patch'));
    for (const file of files) assert.equal(resident.patchedSources[file], overlay.patchedSources[file]);
  }
});

test('v0.1.8 pins model-only subagent settings in both execution modes', async () => {
  const root = resolve('../patches/v018');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const overlay = JSON.parse(await readFile(join(root, 'resident-executor.json'), 'utf8'));
  const name = 'step-code-desktop-subagent-model-only.patch';
  const adapter = 'packages/coding-agent/src/features/subagent/rpc-adapter.ts';
  const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
  assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), manifest.patches[name]);
  assert.ok(manifest.patchIds.includes('desktop-subagent-model-only'));
  assert.match(manifest.patchedSources[adapter], /^[a-f0-9]{40}$/);
  assert.notEqual(manifest.patchedSources[adapter], overlay.patchedSources[adapter]);
  if (process.platform === 'win32' && process.arch === 'x64') {
    const { manifest: resident } = await (await import('../scripts/runtime-baseline.mjs')).readRuntimeBaseline('v018-resident');
    assert.ok(resident.patchIds?.includes('desktop-subagent-model-only'));
    assert.ok(Object.keys(resident.patches).indexOf(name) < Object.keys(resident.patches).indexOf('step-code-desktop-resident.patch'));
    assert.equal(resident.patchedSources[adapter], overlay.patchedSources[adapter]);
  }
});

test('v0.1.7 retains the complete Desktop patch inventory without duplicate upstream overlays', async () => {
  const root = resolve('../patches/v017');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const previous = JSON.parse(await readFile(resolve('../patches/v016/manifest.json'), 'utf8'));
  assert.equal(manifest.commit, '29eb460780489801ce8afc8bffc1a2efae7cbded');
  assert.deepEqual(manifest.upstream.commits, []);
  assert.deepEqual(Object.keys(manifest.patches), [...Object.keys(previous.patches),
    'step-code-desktop-v017.patch', 'step-code-desktop-mcp-credentials.patch', 'step-code-desktop-plugin-host.patch',
    'step-code-desktop-ultra.patch', 'step-code-desktop-workflow-role.patch', 'step-code-desktop-startup.patch',
    'step-code-desktop-optional-mcp.patch', 'step-code-desktop-plugin-mcp-reload.patch',
    'step-code-desktop-subagent-role-models.patch', 'step-code-desktop-subagent-session-privacy.patch',
    'step-code-desktop-gemini-api.patch', 'step-code-desktop-web-search.patch']);
  assert.deepEqual(Object.keys(manifest.platforms.darwin.patches), Object.keys(previous.platforms.darwin.patches));
  const touched = new Set<string>();
  for (const [name, hash] of Object.entries(manifest.patches)) {
    const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), hash, name);
    for (const match of bytes.toString().matchAll(/^\+\+\+ b\/(.+)$/gm)) touched.add(match[1]);
  }
  assert.deepEqual([...touched].sort(), Object.keys(manifest.patchedSources).sort(),
    'Every shared patch output, including added files, must be checked before staging');
  for (const relative of Object.keys(previous.patchedSources)) {
    assert.ok(relative in manifest.patchedSources, `${relative} integration was lost in migration`);
  }
  for (const entries of [manifest.sources, manifest.patchedSources, manifest.platforms.darwin.patchedSources]) {
    for (const [relative, hash] of Object.entries(entries)) {
      assert.ok(touched.has(relative) || relative === 'packages/coding-agent/test/shell-process-tree-darwin.test.ts');
      assert.match(String(hash), /^[0-9a-f]{40}$/);
    }
  }
  for (const [name, hash] of Object.entries(manifest.platforms.darwin.patches)) {
    const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), hash, name);
  }
  const plan = await readFile(join(root, 'step-code-desktop-plan.patch'), 'utf8');
  assert.match(plan, /recordPendingProposal\(planHash\)/);
  assert.match(plan, /getLeafId\(\) === leafId/);
  assert.ok(!plan.includes('[Desktop Plan mode active]'), 'Use native mode announcements, not duplicated user text');
  const launch = await readFile(resolve('electron/session-collaboration.ts'), 'utf8');
  assert.match(launch, /'--desktop-plan-review', '--plan-review-surface'/);
  const stage = await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8');
  const selector = await readFile(resolve('scripts/runtime-baseline.mjs'), 'utf8');
  assert.match(selector, /patches\/v017\/manifest\.json/);
  assert.match(stage, /'desktop-mcp-credential-isolation'/);
  assert.match(stage, /'desktop-plugin-host-launch'/);
  assert.match(stage, /'desktop-ultra-effort'/);
  assert.match(stage, /'desktop-async-startup'/);
  const credentials = await readFile(join(root, 'step-code-desktop-mcp-credentials.patch'), 'utf8');
  assert.match(credentials, /-\s+const credential = readStoredCredential/);
  assert.match(credentials, /\+export const STEP_LOGIN_SUPPLIED_ENV: readonly string\[\] = \[\]/);
});

test('Shared v0.1.6 patch manifest pins every reviewed pre-image, result and patch', async () => {
  const root = resolve('../patches/v016');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.commit, '81e79bc4b699148d6823fedde9b5e70d9a80255f');
  assert.deepEqual(manifest.upstream.commits.map((entry: { sha: string }) => entry.sha), [
    '7487124e7b27c604535fc8439ccd0d0b81c5c299',
    '90a57820c81c6e78e4a3ea5be3f66694ac038611',
  ]);
  for (const entry of manifest.upstream.commits) {
    const bytes = Buffer.from((await readFile(join(root, entry.patch), 'utf8')).replace(/\r\n/g, '\n'));
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(actual, entry.hash, `${entry.patch} changed without a reviewed manifest update`);
  }
  assert.ok(Object.keys(manifest.sources).every(path => path in manifest.patchedSources));
  assert.deepEqual(Object.keys(manifest.patchedSources).filter(path => !(path in manifest.sources)).sort(), [
    'packages/coding-agent/src/core/session-import/parsers.ts',
    'packages/coding-agent/src/core/session-import/service.ts',
    'packages/coding-agent/src/core/session-import/types.ts',
    'packages/coding-agent/src/features/subagent/display-text.ts',
    'packages/coding-agent/src/modes/rpc/desktop-btw.ts',
    'packages/coding-agent/src/modes/rpc/desktop-completion-review.ts',
    'packages/coding-agent/test/desktop-background-replies.test.ts',
    'packages/coding-agent/test/session-import.test.ts',
  ]);
  assert.deepEqual(Object.keys(manifest.patches).sort(),
    ['step-code-desktop-auto-resume.patch', 'step-code-desktop-background-agents.patch', 'step-code-desktop-background-reply.patch', 'step-code-desktop-btw.patch',
      'step-code-desktop-clarification.patch', 'step-code-desktop-completion-review.patch', 'step-code-desktop-cron-enhancements.patch',
      'step-code-desktop-cron-management.patch',
      'step-code-desktop-cron-recovery-guard.patch', 'step-code-desktop-cron-recovery.patch',
      'step-code-desktop-cron-scope.patch', 'step-code-desktop-cron.patch',
      'step-code-desktop-plan.patch', 'step-code-desktop-plugins.patch', 'step-code-desktop-subagent-redaction.patch',
      'step-code-desktop-template-input.patch', 'step-code-desktop-v016.patch',
      'step-code-desktop.patch', 'step-code-session-import.patch']);
  assert.equal(manifest.sources['packages/coding-agent/src/features/step-cron.ts'], '6f881338a5d4ac34a416706a1e72b1f6e181cff3');
  assert.notEqual(manifest.patchedSources['packages/coding-agent/src/features/step-cron.ts'],
    manifest.sources['packages/coding-agent/src/features/step-cron.ts']);
  assert.ok(manifest.sources['packages/coding-agent/src/features/subagent/lane-lifecycle.ts']);
  assert.ok(await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8').then(text => text.includes("'desktop-subagent-redaction'")),
    'staged runtime advertises the required subagent redaction boundary');
  assert.ok(await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8').then(text => text.includes("'desktop-template-input'")),
    'staged runtime also retains template input provenance');
  for (const [name, hash] of Object.entries(manifest.patches)) {
    const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(actual, hash, `${name} changed without a reviewed manifest update`);
  }
  for (const sources of [manifest.sources, manifest.patchedSources]) {
    for (const [relative, hash] of Object.entries(sources)) {
      assert.match(relative, /^(packages\/coding-agent\/(?:src|test)\/|scripts\/)[a-zA-Z0-9/_-]+(?:\.test)?\.(?:ts|mjs)$/);
      assert.match(String(hash), /^[0-9a-f]{40}$/);
    }
  }
});

test('Darwin additions retain the complete shared integration and pin their own sources', async () => {
  const root = resolve('../patches/v016');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const darwin = manifest.platforms.darwin;
  assert.deepEqual(darwin.patchIds, ['desktop-darwin-process-tree']);
  assert.deepEqual(Object.keys(darwin.patchedSources).sort(), [
    'packages/coding-agent/src/utils/shell.ts', 'packages/coding-agent/test/shell-process-tree-darwin.test.ts',
    'packages/coding-agent/test/workflow-extension.test.ts', 'packages/coding-agent/test/workflow-runtime.test.ts',
  ]);
  for (const [name, expected] of Object.entries(darwin.patches)) {
    const bytes = Buffer.from((await readFile(join(root, name), 'utf8')).replace(/\r\n/g, '\n'));
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), expected);
  }
  const stage = await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8');
  assert.match(stage, /integrationManifest\.patchedSources, \.\.\.platformManifest\?\.patchedSources/);
  assert.match(stage, /'desktop-background-control'/);
  assert.match(stage, /'desktop-background-reply'/);
  assert.match(stage, /'desktop-btw'/);
  assert.ok(!stage.includes('3ba89e0cbfe6be78cccdafb5aeafd2592177cbb8'));
});

test('staging rejects the wrong upstream before touching runtime through every source selector', { skip: !['win32', 'darwin'].includes(process.platform) }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-stage-'));
  try {
    const upstream = join(root, 'Step-Code');
    const desktop = join(root, 'Desktop');
    const manifest = join(desktop, 'runtime', 'manifest.json');
    await mkdir(upstream);
    await mkdir(join(desktop, 'runtime'), { recursive: true });
    await writeFile(manifest, 'existing-runtime');
    execFileSync('git', ['init', '--quiet', upstream]);
    execFileSync('git', ['-C', upstream, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture']);
    for (const selector of ['default', 'environment', 'argument']) {
      const env = { ...process.env };
    delete env.DESKTOP_STEP_CODE_SOURCE;
    delete env.DESKTOP_RUNTIME_BASELINE;
      if (selector === 'environment') env.DESKTOP_STEP_CODE_SOURCE = upstream;
      if (selector === 'argument') env.DESKTOP_STEP_CODE_SOURCE = join(root, 'missing-source');
      const result = spawnSync(process.execPath, [resolve('scripts/stage-runtime.mjs'), ...(selector === 'argument' ? [upstream] : [])],
        { cwd: desktop, env, encoding: 'utf8' });
      assert.equal(result.status, 1, selector);
      assert.match(result.stderr, /does not match the pinned Desktop baseline/, selector);
      assert.equal(await readFile(manifest, 'utf8'), 'existing-runtime', selector);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A pin bump moves four things together: the guard, the patch, the apply script and the
// instructions. The first three are coupled by the guard itself; this couples the fourth so a
// stale build instruction fails in CI instead of on a contributor's machine.
test('every documented pin matches the staging guard', async () => {
  const { validateDocumentation } = await import('../../scripts/ci-docs.mjs');
  validateDocumentation();
});

test('staging and both package verifiers share the runtime baseline selector', async () => {
  for (const helper of ['stage-runtime.mjs', 'build-remote-adapter.mjs', 'package-verification.mjs', 'verify-macos-package.mjs']) {
    const text = await readFile(resolve('scripts', helper), 'utf8');
    assert.match(text, /from '\.\/runtime-baseline\.mjs'/, helper);
    assert.doesNotMatch(text, /patches\/v\d{3}\/manifest\.json/, helper);
  }
  const { defaultRuntimeBaseline, readRuntimeBaseline } = await import('../scripts/runtime-baseline.mjs');
  const stable = await readRuntimeBaseline(defaultRuntimeBaseline);
  assert.equal(stable.manifest.commit, '5309624e5deff3d8fee031f0853fe7e07bc68801');
  assert.equal((await readRuntimeBaseline('v017')).manifest.commit, '29eb460780489801ce8afc8bffc1a2efae7cbded');
  await assert.rejects(() => readRuntimeBaseline('../v018'), /Unknown Desktop runtime baseline/);
});

test('standalone worker helpers for the default runtime use the stable integration manifest', async () => {
  for (const helper of [
    'verify-usage-worker.mjs',
    'build-plugin-center-verification.mjs', 'package-plugin-center-preview.mjs',
    'verify-plugin-center-package.mjs',
  ]) {
    const text = await readFile(resolve('scripts', helper), 'utf8');
    assert.match(text, /readRuntimeBaseline\(\)/, `${helper} must select a reviewed integration manifest`);
    assert.doesNotMatch(text, /patches\/v\d{3}/, `${helper} bypasses the shared selector`);
  }
});

test('the Desktop-only compile-cache extension is staged and launched without changing the upstream entry', async () => {
  const stage = await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8');
  const verification = await readFile(resolve('scripts/build-plugin-center-verification.mjs'), 'utf8');
  const main = await readFile(resolve('electron/main.ts'), 'utf8');
  assert.ok(stage.includes("cp('electron/runtime-compile-cache.mjs', join(runtime, 'runtime-compile-cache.mjs'))"));
  assert.ok(verification.includes("'runtime-compile-cache.mjs'"));
  assert.ok(main.includes("NODE_COMPILE_CACHE: join(dataRoot, 'compile-cache')"));
  assert.ok(main.includes("'--extension', join(runtimeRoot, 'runtime-compile-cache.mjs')"));
  assert.ok(stage.includes("entry: 'step/dist/bundle/step.js'"));
});

test('the plugin verification build retains the host pages and dedicated startup preload', async () => {
  const verification = await readFile(resolve('scripts/build-plugin-center-verification.mjs'), 'utf8');
  const rendererInputs = /\brolldownOptions:\s*\{\s*input:\s*\[([^\]]*)\]/u.exec(verification)?.[1] ?? '';
  for (const entry of ['index.html', 'tray-menu.html', 'startup-logo.html']) {
    assert.ok(rendererInputs.includes(`'${entry}'`), `missing verification renderer entry: ${entry}`);
  }
  assert.match(verification, /\bentryPoints:\s*\[[^\]]*'electron\/startup-preload\.ts'/u);
});

test('staging includes the capability admin failure classifier', async () => {
  const stage = await readFile(resolve('scripts/stage-runtime.mjs'), 'utf8');
  const admin = await readFile(resolve('electron/capability-admin.mjs'), 'utf8');
  assert.match(admin, /from '\.\/capability-failure\.mjs'/);
  assert.ok(stage.includes("await cp('electron/capability-failure.mjs', join(runtime, 'capability-failure.mjs'))"));
  assert.match(admin, /refreshMarketplace: refreshGitMarketplace/);
  assert.ok(stage.includes("await cp('electron/marketplace-refresh.mjs', join(runtime, 'marketplace-refresh.mjs'))"));
  for (const name of ['build-plugin-center-verification.mjs', 'package-plugin-center-preview.mjs']) {
    const script = await readFile(resolve('scripts', name), 'utf8');
    assert.ok(script.includes("'marketplace-refresh.mjs'"), `${name} must include the Git refresher`);
  }
});
