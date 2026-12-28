import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const verificationUri = 'https://github.com/login/device';
const accessTokenUri = 'https://github.com/login/oauth/access_token';

function trustedPath(path: string) {
  return isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(path));
}

async function outsideRepository(directory: string) {
  for (;;) {
    try {
      await stat(join(directory, '.git'));
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
    const parent = dirname(directory);
    if (parent === directory) return true;
    directory = parent;
  }
}

export async function findGithubCli(pathList: string, cwd = process.cwd()) {
  const workingDirectory = await realpath(cwd).catch(() => cwd);
  const name = process.platform === 'win32' ? 'gh.exe' : 'gh';
  for (const part of pathList.split(delimiter)) {
    const directory = part.trim().replace(/^"(.*)"$/, '$1');
    if (!trustedPath(directory)) continue;
    const resolvedDirectory = await realpath(directory).catch(() => '');
    if (!trustedPath(resolvedDirectory) || relative(workingDirectory, resolvedDirectory) === '') continue;
    const executable = await realpath(join(resolvedDirectory, name)).catch(() => '');
    if (!trustedPath(executable) || relative(workingDirectory, dirname(executable)) === '') continue;
    if ((await stat(executable).catch(() => null))?.isFile() && await outsideRepository(resolvedDirectory) &&
      (resolvedDirectory === dirname(executable) || await outsideRepository(dirname(executable)))) {
      return executable;
    }
  }
  return null;
}

const inheritedEnv = new Set(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'GH_CONFIG_DIR', 'SYSTEMROOT', 'WINDIR', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'LC_ALL',
  'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'TEMP', 'TMP', 'TMPDIR']);

function cliEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.create(null);
  for (const [key, value] of Object.entries(source)) {
    const name = key.toUpperCase();
    if (value && inheritedEnv.has(name) && (!['GH_CONFIG_DIR', 'XDG_CONFIG_HOME'].includes(name) || trustedPath(value))) {
      env[name] = value;
    }
  }
  return { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' };
}

const cliDependencies = {
  env: process.env,
  find: findGithubCli,
  execute: (executable: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ stdout: string }> =>
    exec(executable, args, { cwd: dirname(executable), env, windowsHide: true, timeout: 10_000, maxBuffer: 8192 }),
};

function tokenValue(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{20,512}$/.test(value) ? value : null;
}

export async function githubCliToken(login: string, dependencies = cliDependencies): Promise<string> {
  const user = login.trim();
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(user)) {
    throw new Error('Enter a valid GitHub username.');
  }
  const env = cliEnvironment(dependencies.env);
  const executable = await dependencies.find(Object.entries(dependencies.env)
    .find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '');
  if (!executable) throw new Error('GitHub CLI was not found on the application PATH.');
  try {
    // Older gh versions read the named token directly and have no refresh option.
    const { stdout: help } = await dependencies.execute(executable, ['auth', 'token', '--help'], env);
    if (!help.includes('--user') || !help.includes('--hostname')) throw new Error('Unsupported GitHub CLI');
    const args = ['auth', 'token', '--hostname', 'github.com', '--user', user];
    if (help.includes('--no-refresh')) args.push('--no-refresh');
    const { stdout } = await dependencies.execute(executable, args, env);
    const token = tokenValue(stdout.trim());
    if (token) return token;
  } catch {
    // execFile errors may contain credential output; never return them to the caller.
  }
  throw new Error('Could not import this GitHub account. Check the account name and update GitHub CLI.');
}

export interface GithubDevicePrompt {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
}

interface GithubBrowserOptions {
  clientId: string;
  onDeviceCode: (request: GithubDevicePrompt) => void | Promise<void>;
  mode?: import('../src/github-contract').GitHubMode;
  signal?: AbortSignal;
}

const browserDependencies = {
  request: (url: string, options: RequestInit) => fetch(url, options),
  wait: (ms: number, signal?: AbortSignal) => sleep(ms, undefined, { signal }),
  now: () => performance.now(),
};

export type GitHubRenewal = { clientId: string; refreshToken: string; expiresAt: number };
export type GitHubGrant = { token: string; renewal: GitHubRenewal };

function grant(data: Record<string, unknown>, clientId: string): GitHubGrant {
  const token = tokenValue(data.access_token);
  const refreshToken = tokenValue(data.refresh_token);
  const seconds = data.expires_in;
  if (!token || !refreshToken || typeof seconds !== 'number' || !Number.isSafeInteger(seconds)
    || seconds <= 0 || seconds > 31_536_000 || String(data.token_type).toLowerCase() !== 'bearer') {
    throw new Error('github:UNAUTHORIZED');
  }
  return { token, renewal: { clientId, refreshToken, expiresAt: Date.now() + seconds * 1000 } };
}

export async function refreshGitHubGrant(previous: GitHubRenewal, request = browserDependencies.request): Promise<GitHubGrant> {
  let response: Response;
  let data: Record<string, unknown>;
  try {
    response = await request(accessTokenUri, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: previous.clientId, grant_type: 'refresh_token', refresh_token: previous.refreshToken }),
    });
    data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
  } catch { throw new Error('github:NETWORK'); }
  if (data.error === 'bad_refresh_token') throw new Error('github:UNAUTHORIZED');
  if (!response.ok || data.error) throw new Error('github:UNAVAILABLE');
  return grant(data, previous.clientId);
}

export async function githubBrowserToken(options: GithubBrowserOptions, dependencies = browserDependencies): Promise<string | GitHubGrant> {
  const clientId = options.clientId.trim();
  if (!/^[A-Za-z0-9_]{10,128}$/.test(clientId)) throw new Error('Enter a valid GitHub OAuth application client ID.');
  const { signal } = options;
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('GitHub sign-in was cancelled.');
  };

  const post = async (url: string, payload: Record<string, string>, timeout = 15_000) => {
    checkCancelled();
    const deadline = AbortSignal.timeout(Math.max(1, Math.min(15_000, Math.ceil(timeout))));
    try {
      const response = await dependencies.request(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      const data: unknown = await response.json();
      if (data && typeof data === 'object' && !Array.isArray(data) && (response.ok || response.status === 400)) {
        return data as Record<string, unknown>;
      }
    } catch {
      checkCancelled();
    }
    throw new Error('Could not complete sign-in with GitHub.');
  };

  const scope = options.mode === 'development' ? 'repo workflow' : options.mode === 'read' ? 'read:user' : 'repo';
  const device = await post(`${verificationUri}/code`, { client_id: clientId, scope });
  if (device.error === 'device_flow_disabled') throw new Error('Enable device flow for this GitHub OAuth application.');
  const { device_code: deviceCode, user_code: userCode, expires_in: expiresIn, interval } = device;
  if (device.verification_uri !== verificationUri || typeof deviceCode !== 'string' ||
    !/^[A-Za-z0-9_-]{16,512}$/.test(deviceCode) || typeof userCode !== 'string' || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode) ||
    typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn) || expiresIn <= 0 || expiresIn > 1800 ||
    typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval <= 0 || interval > 300) {
    throw new Error('GitHub did not provide a valid device code. Check the OAuth application client ID.');
  }
  checkCancelled();
  const deadline = dependencies.now() + expiresIn * 1000;
  await options.onDeviceCode({ userCode, verificationUri, expiresIn });
  let delay = interval * 1000;
  while (dependencies.now() + delay < deadline) {
    checkCancelled();
    try {
      await dependencies.wait(delay, signal);
    } catch {
      checkCancelled();
      throw new Error('Could not complete sign-in with GitHub.');
    }
    if (dependencies.now() >= deadline) break;
    const result = await post(accessTokenUri, {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }, deadline - dependencies.now());
    checkCancelled();
    if (dependencies.now() >= deadline) break;
    const token = tokenValue(result.access_token);
    if (token && typeof result.token_type === 'string' && result.token_type.toLowerCase() === 'bearer') {
      return result.expires_in === undefined ? token : grant(result, clientId);
    }
    if (result.error === 'slow_down') {
      delay = Math.max(delay + 5000, typeof result.interval === 'number' && Number.isSafeInteger(result.interval) ? result.interval * 1000 : 0);
    } else if (result.error === 'expired_token') {
      break;
    } else if (result.error === 'access_denied') {
      throw new Error('GitHub sign-in was denied.');
    } else if (result.error !== 'authorization_pending') {
      throw new Error('GitHub did not authorize this application.');
    }
  }
  checkCancelled();
  throw new Error('The GitHub device code expired. Start sign-in again.');
}
