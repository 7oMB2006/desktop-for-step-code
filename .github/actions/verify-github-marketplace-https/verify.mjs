import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const GITHUB_MARKETPLACE_SHA = 'b3889e82d40be7b84efdfffa501e2bf6be7368bd';
export const GITHUB_MARKETPLACE_ORIGIN = 'https://github.com/7oMB2006/dfsc-community-plugins.git';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixturePath = 'integration/verify-dfsc-github.mjs';
const clientPatch = fileURLToPath(new URL('./built-in-workspace.patch', import.meta.url));
const launchEnvironmentKeys = /^(?:path|pathext|systemroot|windir|comspec|tmp|tmpdir|temp|lang|lc_all)$/iu;
const fullSha = /^[a-f0-9]{40}$/u;

export function marketplaceEnvironments(environment, scratch, platform, loginHome = () => userInfo().homedir) {
  const isolated = Object.fromEntries(Object.entries(environment).filter(([key]) => launchEnvironmentKeys.test(key)));
  Object.assign(isolated, { HOME: scratch, USERPROFILE: scratch, XDG_CONFIG_HOME: scratch });
  const git = { ...isolated, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig'), GIT_ATTR_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'https', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', NETRC: join(scratch, '.netrc') };
  if (platform === 'win32') return { git, verifier: { ...isolated,
    APPDATA: join(scratch, 'AppData', 'Roaming'), LOCALAPPDATA: join(scratch, 'AppData', 'Local') } };
  if (platform !== 'darwin') return { git, verifier: isolated };
  // Electron's login Keychain can block startup before the first window if its
  // outer HOME is synthetic. The pinned fixture still isolates userData and its
  // Git subprocess, and Desktop isolates the runtime and marketplace Git home.
  const home = loginHome();
  assert.ok(isAbsolute(home) && home !== scratch, 'Expected the native macOS login home for Electron');
  return { git, verifier: { ...isolated, HOME: home } };
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function run() {
  const appSha = process.env.DFSC_MARKET_VERIFY_APP_SHA;
  const requestedExecutable = process.env.DFSC_MARKET_VERIFY_EXE;
  const requestedOutput = process.env.DFSC_MARKET_VERIFY_OUTPUT || undefined;
  assert.ok(fullSha.test(appSha ?? ''), 'Specify the full SHA used to build the package');
  assert.ok(requestedExecutable && isAbsolute(requestedExecutable), 'Specify an absolute packaged executable path');
  assert.ok(!requestedOutput || isAbsolute(requestedOutput), 'Specify an absolute evidence directory');
  const { platform, arch } = process;
  assert.ok(platform === 'win32' && arch === 'x64' || platform === 'darwin' && arch === 'arm64',
    'Run the verifier on native Windows x64 or macOS ARM64');

  const executable = await realpath(requestedExecutable);
  const archive = platform === 'win32' ? join(dirname(executable), 'resources', 'app.asar')
    : join(dirname(executable), '..', 'Resources', 'app.asar');
  const [executableInfo, archiveInfo] = await Promise.all([lstat(executable), lstat(archive)]);
  assert.ok(executableInfo.isFile() && archiveInfo.isFile(), 'The tested native package must contain its executable and app.asar');
  const [executableHash, archiveHash] = await Promise.all([sha256(executable), sha256(archive)]);
  const base = await realpath(process.env.RUNNER_TEMP || tmpdir());
  const scratch = await mkdtemp(join(base, 'dfsc-marketplace-source-'));
  try {
    const checkout = join(scratch, 'market');
    const { git: gitEnvironment, verifier: verifierEnvironment } = marketplaceEnvironments(process.env, scratch, platform);
    if (platform === 'win32') {
      await Promise.all([verifierEnvironment.APPDATA, verifierEnvironment.LOCALAPPDATA]
        .map(directory => mkdir(directory, { recursive: true })));
    }
    const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
      cwd: scratch, env: gitEnvironment, encoding: 'utf8', timeout: 120000,
    }).trim();

    await mkdir(checkout);
    await writeFile(gitEnvironment.NETRC, '');
    await writeFile(gitEnvironment.GIT_CONFIG_GLOBAL, '[credential]\n\thelper =\n[http]\n\tsslVerify = true\n\tfollowRedirects = false\n\temptyAuth = false\n');
    assert.equal(git(root, 'rev-parse', 'HEAD'), appSha, 'Package source must match the checked-out application commit');
    git(checkout, 'init', '--template=', '--initial-branch=main');
    git(checkout, 'fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--', GITHUB_MARKETPLACE_ORIGIN, GITHUB_MARKETPLACE_SHA);
    assert.equal(git(checkout, 'rev-parse', 'FETCH_HEAD'), GITHUB_MARKETPLACE_SHA);
    git(checkout, 'checkout', '--detach', GITHUB_MARKETPLACE_SHA);
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), GITHUB_MARKETPLACE_SHA);
    // Adapt only the pinned verifier to the client's built-in workspace; never
    // patch the market metadata or any of the bytes the native UI installs.
    const patchArgs = ['--index', `--include=${fixturePath}`, clientPatch];
    git(checkout, 'apply', '--check', ...patchArgs);
    git(checkout, 'apply', ...patchArgs);
    assert.equal(git(checkout, 'diff', '--cached', '--name-only', 'HEAD'), fixturePath);

    const output = requestedOutput ?? await mkdtemp(join(base, 'dfsc-marketplace-https-'));
    await mkdir(output, { recursive: true });
    const existing = new Set(await readdir(output));
    execFileSync(process.execPath, [join(checkout, fixturePath)], {
      cwd: checkout, stdio: 'inherit', timeout: 720000,
      // The market fixture passes this diagnostic flag through to isolated Electron.
      env: { ...verifierEnvironment, DFSC_DESKTOP_ROOT: join(root, 'Desktop'), DFSC_VERIFY_EXE: executable,
        DFSC_VERIFY_REVISION: appSha, DFSC_VERIFY_MARKET_HTTPS_SHA: GITHUB_MARKETPLACE_SHA, DFSC_VERIFY_OUTPUT: output,
        CI_DFSC_QUIT_TRACE: '1' },
    });

    const runs = (await readdir(output, { withFileTypes: true })).filter(entry => entry.isDirectory()
      && entry.name.startsWith('market-install-') && !existing.has(entry.name));
    assert.equal(runs.length, 1, 'Expected a new receipt from this marketplace invocation');
    const result = JSON.parse(await readFile(join(output, runs[0].name, 'result.json'), 'utf8'));
    assert.equal(result.passed, true);
    assert.equal(result.platform, platform);
    assert.equal(result.arch, arch);
    assert.equal(result.revision, appSha);
    assert.equal(result.marketRevision, GITHUB_MARKETPLACE_SHA);
    assert.equal(result.downloadedRevision, GITHUB_MARKETPLACE_SHA);
    assert.ok(fullSha.test(result.defaultCloneRevision ?? ''), 'The official Git clone must record its original commit');
    assert.equal(result.gitTransport, 'https-canonical');
    assert.equal(result.origin, GITHUB_MARKETPLACE_ORIGIN);
    assert.equal(result.executablePath, executable);
    assert.equal(result.executableSha256, executableHash);
    assert.equal(result.appArchiveSha256, archiveHash);
    assert.equal(result.realGitHubAccount, false);
    for (const field of ['nativeDiscovery', 'nativeUiInstallAndUninstall', 'installedBytesMatched',
      'nativeSettingsToggle', 'settingsPersistedAcrossRestart', 'builtInDisabledWithoutPackage',
      'marketInstallDidNotEnableWorkspace', 'marketUninstallPreservedWorkspace', 'nativeDisableAfterUninstall'])
      assert.equal(result[field], true, field);
    await writeFile(join(output, 'verified-marketplace.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(`Verified packaged official marketplace acceptance for ${appSha} at ${output}`);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
