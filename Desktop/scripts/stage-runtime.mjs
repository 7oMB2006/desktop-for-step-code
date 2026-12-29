import { cp, lstat, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, resolve, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { assertStagingNodeVersion } from './staging-node-version.mjs';
import { buildRemoteAdapter } from './build-remote-adapter.mjs';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, evaluationRuntimeBaseline, readRuntimeBaseline, residentRuntimeBaseline, rollbackRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';
import { sha256Tree } from './verification-artifacts.mjs';
import { stageSshHelpers } from './stage-ssh-helpers.mjs';
import { buildWindowsHookJob } from './build-windows-hook-job.mjs';
import { buildWindowsResidentJob, buildWindowsWorkerRead, buildWindowsWorkerEdit } from './build-windows-resident-job.mjs';

const args = process.argv.slice(2);
const ciDefault = args[0] === '--ci-default';
const rollback = args[0] === '--rollback-v018';
const releaseRehearsal = args[0] === '--rehearse-v030';
const sshHost = args[0] === '--ssh-host';
const linuxElectronFixture = args[0] === '--linux-electron-fixture';
if (ciDefault && args.length !== 1) throw new Error('CI default staging takes no source or output overrides');
if ((rollback || releaseRehearsal) && (process.platform !== 'win32' || process.arch !== 'x64' || args.length !== 3
  || !isAbsolute(args[1]) || !isAbsolute(args[2]) || basename(args[2]) !== 'runtime'))
  throw new Error(`Use ${args[0]} <absolute ${rollback ? 'v018' : 'v030'} checkout> <new absolute runtime directory> on Windows x64`);
if (ciDefault || rollback || releaseRehearsal || sshHost || linuxElectronFixture) args.shift();
if (args.length > 2 || args.some(arg => arg.startsWith('--'))) throw new Error('Unexpected runtime staging arguments');
if (linuxElectronFixture) {
  if (process.platform !== 'linux' || process.arch !== 'x64' || process.versions.node.split('.')[0] !== '24'
    || args.length !== 2 || args.some(arg => !isAbsolute(arg)) || resolve(args[1]) === resolve('runtime'))
    throw new Error('Use --linux-electron-fixture with an absolute patched checkout and a fresh isolated output on Linux x64 with Node 24');
} else if (sshHost) {
  if (args.length !== 2) throw new Error('Usage: pnpm stage:ssh-host <patched Step Code source> <new output directory>');
  if (!(process.platform === 'linux' && process.arch === 'x64' || process.platform === 'darwin' && process.arch === 'arm64'))
    throw new Error('Stage the SSH host natively on Linux x64 or macOS ARM64');
  if (process.versions.node.split('.')[0] !== '24') throw new Error('SSH host staging requires native Node.js 24.x');
} else if (!((process.platform === 'win32' && process.arch === 'x64') || (process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch)))) throw new Error('Stage on Windows x64 or macOS arm64/x64');
const upstream = resolve(args[0] ?? (ciDefault ? '../Step-Code' : process.env.DESKTOP_STEP_CODE_SOURCE ?? '../Step-Code'));
const runtime = resolve(args[1] ?? 'runtime');
const nodeExecutable = process.platform === 'win32' ? 'node.exe' : 'node';
const selected = ciDefault || linuxElectronFixture ? defaultRuntimeBaseline : rollback ? rollbackRuntimeBaseline : releaseRehearsal ? windowsReleaseBaseline : undefined;
const { name: baseline, manifest: integrationManifest, patchFile } = await readRuntimeBaseline(selected,
  { allowEvaluation: !selected, allowCandidate: !selected, releaseRehearsal });
const evaluation = baseline === evaluationRuntimeBaseline;
const candidate = baseline === candidateRuntimeBaseline;
const release = baseline === windowsReleaseBaseline;
const layered = evaluation || candidate || release;
const platformManifest = integrationManifest.platforms?.[process.platform];
const PINNED_COMMIT = integrationManifest.commit;
const isolatedBaseline = rollback || releaseRehearsal || baseline !== defaultRuntimeBaseline;
if (sshHost && isolatedBaseline) throw new Error('The SSH host requires the default pinned runtime baseline');
if (isolatedBaseline) {
  const localRuntime = resolve('runtime');
  const beneath = (root, path) => {
    const suffix = relative(root, path);
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
  };
  if (!args[1] || beneath(localRuntime, runtime)) {
    throw new Error('Pass a new, explicit runtime output directory for a non-default baseline');
  }
  const actualLocalRuntime = await realpath(localRuntime).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return localRuntime;
  });
  const actualOutput = join(await realpath(dirname(runtime)), basename(runtime));
  if (beneath(actualLocalRuntime, actualOutput)) throw new Error('Non-default staging must not modify the default runtime');
  if ((layered || rollback) && (beneath(await realpath(resolve(import.meta.dirname, '../..')), actualOutput)
    || beneath(await realpath(upstream), actualOutput)))
    throw new Error('Isolated runtime staging requires a directory outside both checkouts');
  const exists = await lstat(runtime).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (exists) throw new Error('Non-default staging cannot replace an existing runtime output directory');
}
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: upstream, encoding: 'utf8' }).trim();
if (commit !== PINNED_COMMIT) {
  // Naming both sides keeps a stale build instruction from reading as a broken checkout.
  throw new Error(`Step Code source does not match the pinned Desktop baseline: source is at ${commit}, pinned is ${PINNED_COMMIT}; check out the pinned commit and reapply ${patchFile}`);
}
assertStagingNodeVersion(process.version, process.platform);
const verifyLayers = () => execFileSync(process.execPath,
  [resolve(import.meta.dirname, '../..', dirname(patchFile), 'replay.mjs'), upstream, '--verify'],
  { stdio: 'inherit', windowsHide: true });
if (layered) {
  if (process.version !== 'v24.16.0') throw new Error('Layered runtime staging requires Node 24.16.0');
  verifyLayers();
}
// The manifest advertises the patch set below, so staging must prove the sources are
// actually patched instead of trusting the working tree. `pnpm package` never applies the
// patch itself; CI does it separately, and an unpatched checkout staged locally would
// ship a runtime whose manifest claims patches that are not there.
const patchedFiles = Object.entries({ ...integrationManifest.patchedSources, ...platformManifest?.patchedSources })
  // Full paths distinguish core/extensions/types.ts from session-import/types.ts.
  .map(([relative, expected]) => [relative, relative, expected]);
// Full replay checks the inventory against both Git trees and the entire working tree.
const patchedSourceHashes = layered ? integrationManifest.patchedSources : {};
for (const [name, relative, expected] of layered ? [] : patchedFiles) {
  // hash-object applies the repository's own attribute filters (upstream pins
  // `* text=auto eol=lf`), so the check tolerates any line ending a checkout
  // produced instead of rejecting a correctly patched tree.
  const hash = execFileSync('git', ['hash-object', relative], { cwd: upstream, encoding: 'utf8' }).trim();
  if (hash !== expected) {
    throw new Error(`Patched source ${relative} does not match the expected content; apply ${patchFile} with scripts/apply-step-code-desktop-patch.mjs before staging`);
  }
  patchedSourceHashes[name] = hash;
}
if (sshHost || isolatedBaseline || linuxElectronFixture) await mkdir(runtime);
else {
  const existing = await lstat(runtime).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (await realpath(runtime) !== runtime) throw new Error('Refusing to stage over a redirected runtime');
    const previous = await readFile(join(runtime, 'manifest.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const prior = previous && JSON.parse(previous);
    if (!prior || prior.commit !== PINNED_COMMIT || prior.evaluationOnly !== undefined || prior.runtimeCandidate !== undefined
      || prior.dailyCandidate !== undefined || prior.releaseRehearsal !== undefined || prior.patchedTree !== undefined
      || prior.runtimeRelease !== (release ? baseline : undefined)
      || (release ? prior.tree !== integrationManifest.tree
        : prior.windowsResidentJobSha256 !== undefined || prior.taskResourceHelperSha256 !== undefined)) {
      throw new Error('Runtime directory belongs to a different or unknown baseline; stage into a new directory or use a fresh checkout');
    }
    for (const target of [join(runtime, 'step'), join(runtime, 'step/dist')]) {
      const actual = await realpath(target).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (actual && actual !== target) throw new Error('Refusing to stage over a redirected Step Code directory');
    }
  }
}

const source = join(upstream, 'packages/coding-agent');
// Source hashes do not prove the bundle contains those sources. Rebuild patched
// loop code first; the CLI's bundle helper does not rebuild these packages.
const npmEntry = resolve(dirname(process.execPath), process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
await readFile(npmEntry);
if (layered) {
  // The public workspace builds providers offline, then the dependencies and split CLI in order.
  execFileSync(process.execPath, [npmEntry, 'run', 'build:workspace'], { cwd: upstream, stdio: 'inherit', windowsHide: true });
  verifyLayers();
} else {
  if (integrationManifest.patchIds?.includes('desktop-hooks-bridge')) {
    execFileSync(process.execPath, [npmEntry, '--prefix', join(upstream, 'packages/agent-core'), 'run', 'build'],
      { cwd: upstream, stdio: 'inherit' });
  }
  execFileSync(process.execPath, [npmEntry, '--prefix', source, 'run', 'build'], { cwd: upstream, stdio: 'inherit' });
}
for (const worker of ['activity-worker.js', 'session-index-worker.js', 'image-resize-worker.js']) {
  // Worker URLs are relative to their owning bundle chunk, not always the root.
  await readFile(join(source, 'dist/bundle/chunks', worker)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return readFile(join(source, 'dist/bundle', worker));
  });
}
const currentNode = await readFile(process.execPath);
const nodeSha256 = createHash('sha256').update(currentNode).digest('hex');
let matchingLicense = false;
try {
  const previous = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  await readFile(join(runtime, 'node/LICENSE'));
  matchingLicense = previous.node === process.version && previous.nodeSha256 === nodeSha256;
} catch {}
await mkdir(join(runtime, 'node'), { recursive: true });
// Restaging over an identical binary is a pure rewrite; behavior-monitoring security
// software can deny rewriting a live node.exe while still allowing the first copy.
const stagedNode = join(runtime, 'node', nodeExecutable);
const alreadyStaged = await readFile(stagedNode).then(staged => staged.equals(currentNode)).catch(() => false);
if (!alreadyStaged) await cp(process.execPath, stagedNode);
if (!matchingLicense) {
  // The Node distribution ships its own license, which is the exact copy for the
  // bundled binary; the version-tagged remote file is the fallback for a bare node.
  const licenseText = await readFile(join(dirname(process.execPath), sshHost || linuxElectronFixture ? '../LICENSE' : 'LICENSE'), 'utf8').catch(() => undefined)
    ?? await (async () => {
      const licenseResponse = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`);
      if (!licenseResponse.ok) throw new Error('Unable to obtain the matching Node distribution license');
      return licenseResponse.text();
    })();
  await writeFile(join(runtime, 'node/LICENSE'), licenseText);
}
// A bundle rebuild can rename chunks or remove obsolete exports. Copying over the
// old dist would retain those files in the packaged runtime. All source guards and
// the upstream build above have succeeded before replacing this generated tree.
if (!sshHost) await rm(join(runtime, 'step/dist'), { recursive: true, force: true });
await cp(join(source, 'dist'), join(runtime, 'step/dist'), { recursive: true });
for (const name of ['package.json', 'README.md']) await cp(join(source, name), join(runtime, 'step', name));
for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) await cp(join(upstream, name), join(runtime, name));
await cp('../LICENSE', join(runtime, 'DESKTOP-LICENSE'));
const {
  windowsHookJobSha256, windowsResidentJobSha256, taskResourceHelperSha256,
  windowsWorkerReadSha256, windowsWorkerEditSha256, workerRestrictedSha256, workerCasesSha256,
} = sshHost ? { windowsHookJobSha256: await stageSshHelpers(runtime, stagedNode) } : await stageDesktopHelpers();
await build({ entryPoints: ['electron/project-instructions-extension.ts'], outfile: join(runtime, 'project-instructions.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24' });

async function stageDesktopHelpers() {
  await cp('electron/admin.mjs', join(runtime, 'admin.mjs'));
  await cp('electron/worker-restricted.mjs', join(runtime, 'worker-restricted.mjs'));
  const workerRestrictedSha256 = createHash('sha256').update(await readFile(join(runtime, 'worker-restricted.mjs'))).digest('hex');
  const casesRunner = join(runtime, 'worker-cases.cjs');
  await build({ entryPoints: ['electron/worker-cases.cjs'], outfile: casesRunner, bundle: true, platform: 'node', format: 'cjs' });
  await cp('node_modules/@jitl/quickjs-singlefile-cjs-release-sync/LICENSE', join(runtime, 'worker-cases.LICENSE'));
  const workerCasesSha256 = createHash('sha256').update(await readFile(casesRunner)).digest('hex');
  const windowsWorkerReadSha256 = process.platform === 'win32'
    ? await buildWindowsWorkerRead(join(runtime, 'windows-worker-read.exe')) : undefined;
  const windowsWorkerEditSha256 = process.platform === 'win32'
    ? await buildWindowsWorkerEdit(join(runtime, 'windows-worker-edit.exe')) : undefined;
  const refreshSource = join(upstream, 'packages/providers/src/step-provider/login-refresh.ts');
  if (baseline !== 'v017') await build({ entryPoints: [refreshSource], outfile: join(runtime, 'account-refresh.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node24' });
  await cp('electron/subagent-definitions.mjs', join(runtime, 'subagent-definitions.mjs'));
  const windowsRuntimeJob = join(runtime, 'windows-runtime-job.ps1');
  await cp('electron/windows-runtime-job.ps1', windowsRuntimeJob);
  const windowsHookJobSha256 = process.platform === 'win32'
    ? await buildWindowsHookJob(join(runtime, 'windows-hook-job.exe'), windowsRuntimeJob) : undefined;
  // Dedicated CLI task Jobs use this helper too, without enabling the Resident executor.
  const windowsResidentJobSha256 = baseline === residentRuntimeBaseline || layered
    ? await buildWindowsResidentJob(join(runtime, 'windows-resident-job.exe')) : undefined;
  const taskResourceHelperSha256 = layered
    ? await buildWindowsResidentJob(join(runtime, 'windows-task-resources.exe'), resolve('electron/windows-task-resources.cs')) : undefined;
  await build({ entryPoints: ['electron/compaction-configuration.ts'], outfile: join(runtime, 'compaction-configuration.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node24' });
  await cp('electron/capability-admin.mjs', join(runtime, 'capability-admin.mjs'));
  await cp('electron/capability-failure.mjs', join(runtime, 'capability-failure.mjs'));
  await cp('electron/marketplace-refresh.mjs', join(runtime, 'marketplace-refresh.mjs'));
  await cp('electron/capability-settings.mjs', join(runtime, 'capability-settings.mjs'));
  await cp('electron/plugin-hooks.mjs', join(runtime, 'plugin-hooks.mjs'));
  await cp('electron/hooks-schema.mjs', join(runtime, 'hooks-schema.mjs'));
  await cp('electron/hook-runtime-schema.mjs', join(runtime, 'hook-runtime-schema.mjs'));
  await cp('electron/plugin-files.mjs', join(runtime, 'plugin-files.mjs'));
  await cp('electron/plugin-read-scope.mjs', join(runtime, 'plugin-read-scope.mjs'));
  await cp('electron/plugin-release.mjs', join(runtime, 'plugin-release.mjs'));
  await cp('electron/theme-composition.mjs', join(runtime, 'theme-composition.mjs'));
  await cp('electron/plugin-update.mjs', join(runtime, 'plugin-update.mjs'));
  await cp('electron/plugin-schema-update.mjs', join(runtime, 'plugin-schema-update.mjs'));
  await cp('electron/plugin-configuration.mjs', join(runtime, 'plugin-configuration.mjs'));
  await cp('electron/session-import.mjs', join(runtime, 'session-import.mjs'));
  await build({ entryPoints: ['electron/session-import-sources.mjs'], outfile: join(runtime, 'session-import-sources.mjs'),
    bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire as desktopCreateRequire } from 'node:module'; const require = desktopCreateRequire(import.meta.url);" } });
  await cp('electron/session-history.mjs', join(runtime, 'session-history.mjs'));
  await build({ entryPoints: ['electron/session-reading-worker.ts'], outfile: join(runtime, 'session-reading-worker.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['./session-history.mjs'] });
  await cp('electron/session-search.mjs', join(runtime, 'session-search.mjs'));
  await cp('electron/steppage-config.mjs', join(runtime, 'steppage-config.mjs'));
  await cp('electron/usage-overview.mjs', join(runtime, 'usage-overview.mjs'));
  await cp('electron/usage-ledger.cjs', join(runtime, 'usage-ledger.cjs'));
  await cp('electron/usage-ledger-overview.mjs', join(runtime, 'usage-ledger-overview.mjs'));
  await cp('electron/desktop-sessions.mjs', join(runtime, 'desktop-sessions.mjs'));
  await cp('electron/desktop-remote.mjs', join(runtime, 'desktop-remote.mjs'));
  await cp('electron/desktop-web-search.mjs', join(runtime, 'desktop-web-search.mjs'));
  await cp('electron/native-step-search.mjs', join(runtime, 'native-step-search.mjs'));
  await cp('electron/runtime-compile-cache.mjs', join(runtime, 'runtime-compile-cache.mjs'));
  await buildRemoteAdapter(upstream, runtime, integrationManifest);
  return { windowsHookJobSha256, windowsResidentJobSha256, taskResourceHelperSha256,
    windowsWorkerReadSha256, windowsWorkerEditSha256, workerRestrictedSha256, workerCasesSha256 };
}

const require = createRequire(join(source, 'package.json'));
async function resolvePackageDirectory(name) {
  let directory = dirname(require.resolve(name));
  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (manifest.name === name) return directory;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`Unable to locate package directory for ${name}`);
}
for (const name of ['jiti', '@silvia-odwyer/photon-node']) {
  const packageDirectory = await resolvePackageDirectory(name);
  await cp(packageDirectory, join(runtime, 'step/node_modules', name), { recursive: true, dereference: true });
}
const patchIds = integrationManifest.patchIds ?? ['windows-build', 'desktop-auth-exports', 'desktop-memory-auth', 'subagent-child-env', 'desktop-summary-rpc', 'desktop-plan-review', 'desktop-clarification-beta', 'desktop-cron-state', 'desktop-cron-management', 'desktop-plugin-management', 'desktop-cron-recovery', 'desktop-cron-management-beta', 'desktop-cron-recovery-guard', 'desktop-session-import', 'desktop-session-cron-scope', 'desktop-auto-resume-origin', 'desktop-background-lifecycle', 'desktop-background-control', 'desktop-btw', 'desktop-template-input', 'desktop-subagent-redaction', 'desktop-background-reply', 'desktop-completion-review', 'desktop-mcp-credential-isolation', 'desktop-plugin-host-launch', 'desktop-ultra-effort', 'desktop-workflow-role', 'desktop-async-startup', 'desktop-plugin-mcp-reload', 'desktop-subagent-role-models', 'desktop-subagent-session-privacy'];
if (baseline === 'v017') patchIds.push('desktop-gemini-api', 'desktop-web-search');
await writeFile(join(runtime, 'manifest.json'), JSON.stringify({ commit, upstreamCommits: (integrationManifest.upstream?.commits ?? []).map(entry => entry.sha),
  ...(evaluation ? { evaluationOnly: true } : candidate ? { runtimeCandidate: baseline } : {}),
  ...(release ? { runtimeRelease: baseline, releaseRehearsal: releaseRehearsal || undefined } : {}),
  ...(layered ? { tree: integrationManifest.tree, patchSha256: integrationManifest.patches,
    lockfileSha256: integrationManifest.lockfileSha256, taskResourceHelperSha256 } : {}),
  payloadSha256: layered || process.platform === 'win32' && baseline === rollbackRuntimeBaseline
    ? await sha256Tree(runtime, { excludeManifest: true }) : undefined,
  platform: process.platform, arch: process.arch, node: process.version, nodeSha256, windowsHookJobSha256, windowsResidentJobSha256,
  windowsWorkerReadSha256, windowsWorkerEditSha256, workerRestrictedSha256, workerCasesSha256,
  entry: 'step/dist/bundle/step.js',
  ...(sshHost ? { layout: 'dfsc-ssh-host-v1' } : {}),
  ...(linuxElectronFixture ? { layout: 'dfsc-linux-electron-fixture-v1' } : {}),
  patches: [...patchIds, ...(platformManifest?.patchIds ?? [])], patchedSourceHashes }, null, 2));
if (rollback || release) {
  const { checkWindowsRuntime } = await import('./release-runtime.mjs');
  await checkWindowsRuntime(runtime, baseline, { releaseRehearsal });
  console.log(`Verified ${rollback ? 'v018 rollback control' : 'v030 Windows runtime'} SHA256: ${await sha256Tree(runtime)}`);
}
console.log(`Staged ${sshHost ? 'DFSC SSH host, Step Code' : 'Step Code'} ${commit} with ${process.version}`);
