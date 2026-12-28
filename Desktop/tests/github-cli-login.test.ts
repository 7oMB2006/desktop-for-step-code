import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { findGithubCli, githubBrowserToken, githubCliToken, refreshGitHubGrant } from '../electron/github-cli-login';

const accessToken = 'gho_fixture_0123456789abcdef';

test('gh import chooses the exact GitHub account without inherited token or refresh', async () => {
  const env = { Path: 'fixture-search-path', HOME: tmpdir(), Gh_ToKeN: 'not-the-token',
    GITHUB_TOKEN: 'not-this-one-either', GH_HOST: 'host.invalid', GH_CONFIG_DIR: './untrusted', GH_DEBUG: 'api' };
  const executable = join(tmpdir(), 'gh.exe');
  const result = await githubCliToken(' Octo-Cat ', {
    env,
    find: async (path) => {
      assert.equal(path, env.Path);
      return executable;
    },
    execute: async (file, args, childEnv) => {
      assert.equal(file, executable);
      if (args.includes('--help')) return { stdout: '--user --hostname --no-refresh' };
      assert.deepEqual(args, ['auth', 'token', '--hostname', 'github.com', '--user', 'Octo-Cat', '--no-refresh']);
      assert.deepEqual(childEnv, { HOME: tmpdir(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
        GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' });
      return { stdout: `${accessToken}\r\n` };
    },
  });
  assert.equal(result, accessToken);
});

test('legacy gh uses explicit login and never retries with the default account', async () => {
  const calls: string[][] = [];
  const result = await githubCliToken('second', {
    env: {}, find: async () => 'gh',
    execute: async (_file, args) => {
      calls.push(args);
      return { stdout: args.includes('--help') ? '--user --hostname' : accessToken };
    },
  });
  assert.equal(result, accessToken);
  assert.deepEqual(calls, [['auth', 'token', '--help'], ['auth', 'token', '--hostname', 'github.com', '--user', 'second']]);
});

test('gh import rejects invalid usernames and redacts all tool failures', async () => {
  let attempted = false;
  const dependencies = {
    env: {},
    find: async () => join(tmpdir(), 'gh.exe'),
    execute: async () => {
      attempted = true;
      throw Object.assign(new Error(accessToken), { stdout: accessToken, stderr: accessToken });
    },
  };
  await assert.rejects(githubCliToken('--help', dependencies), /valid GitHub username/);
  assert.equal(attempted, false);
  await assert.rejects(githubCliToken('octocat', dependencies),
    (error: Error) => error.message.startsWith('Could not import') && !String(error).includes(accessToken) && !error.cause);
});

test('gh executable discovery refuses relative entries and Git working trees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-gh-path-'));
  try {
    const repo = join(root, 'repo');
    const repoBin = join(repo, 'bin');
    const install = join(root, 'install');
    await mkdir(repoBin, { recursive: true });
    await mkdir(install);
    await writeFile(join(repo, '.git'), 'worktree fixture');
    const executable = process.platform === 'win32' ? 'gh.exe' : 'gh';
    await writeFile(join(repoBin, executable), 'untrusted fixture');
    await writeFile(join(install, executable), 'installed fixture');
    assert.equal(await findGithubCli(['.', 'bin', repoBin].join(delimiter), repo), null);
    assert.equal(await findGithubCli(['.', repoBin, install].join(delimiter), repo), await realpath(join(install, executable)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const deviceCode = '0123456789abcdef0123456789abcdef';
const clientId = 'fixtureClientID';
const device = { device_code: deviceCode, user_code: 'AB12-CD34',
  verification_uri: 'https://github.com/login/device', expires_in: 60, interval: 5 };

function browserFixture(results: object[]) {
  let currentTime = 0;
  const waits: number[] = [];
  const requests: Array<{ url: string; options: RequestInit }> = [];
  return {
    waits, requests,
    now: () => currentTime,
    wait: async (ms: number) => {
      waits.push(ms);
      currentTime += ms;
      return undefined;
    },
    request: async (url: string, options: RequestInit) => {
      requests.push({ url, options });
      assert.ok(results.length, 'unexpected request');
      return Response.json(results.shift()!);
    },
  };
}

test('device scopes are explicit and development never requests deletion or organization administration', async () => {
  for (const [mode, scope] of [['read', 'read:user'], ['development', 'repo workflow'], ['custom', 'repo']] as const) {
    const f = browserFixture([device, { access_token: accessToken, token_type: 'bearer' }]);
    await githubBrowserToken({ clientId, mode, onDeviceCode() {} }, f);
    assert.equal((f.requests[0].options.body as URLSearchParams).get('scope'), scope);
  }
});

test('device grant rotates without a client secret or a scope change', async () => {
  const reply = { access_token: accessToken, token_type: 'bearer', expires_in: 28800, refresh_token: 'fixture-refresh-token' };
  const f = browserFixture([device, reply, { ...reply, refresh_token: 'fixture-refresh-token-2' }, { error: 'bad_refresh_token' }]);
  const result = await githubBrowserToken({ clientId, onDeviceCode() {} }, f);
  assert.ok(typeof result === 'object');
  assert.ok(result.renewal.expiresAt > Date.now());
  const next = await refreshGitHubGrant(result.renewal, f.request);
  assert.equal(next.renewal.refreshToken, 'fixture-refresh-token-2');
  assert.deepEqual(Object.fromEntries(f.requests[2].options.body as URLSearchParams),
    { client_id: clientId, grant_type: 'refresh_token', refresh_token: reply.refresh_token });
  await assert.rejects(refreshGitHubGrant(next.renewal, f.request), /^Error: github:UNAUTHORIZED$/);
});

test('device flow returns only the access token, displays only the user code and handles slowdown', async () => {
  const fixture = browserFixture([device, { error: 'authorization_pending' }, { error: 'slow_down', interval: 12 },
    { access_token: accessToken, token_type: 'bearer', refresh_token: 'fixture-refresh-token' }]);
  let prompts = 0;
  const result = await githubBrowserToken({ clientId, onDeviceCode: (prompt) => {
    prompts++;
    assert.deepEqual(prompt, { userCode: device.user_code, verificationUri: device.verification_uri, expiresIn: 60 });
  } }, fixture);
  assert.equal(prompts, 1);
  assert.equal(result, accessToken);
  assert.deepEqual(fixture.waits, [5000, 5000, 12000]);
  assert.equal(fixture.requests[0].url, 'https://github.com/login/device/code');
  assert.deepEqual(Object.fromEntries(fixture.requests[0].options.body as URLSearchParams), { client_id: clientId, scope: 'repo' });
  for (const { url, options } of fixture.requests.slice(1)) {
    assert.equal(url, 'https://github.com/login/oauth/access_token');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(Object.fromEntries(options.body as URLSearchParams), { client_id: clientId, device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  }
});

test('device flow rejects alternate verification URLs before invoking the prompt', async () => {
  const fixture = browserFixture([{ ...device, verification_uri: 'https://github.com.evil.example/login/device' }]);
  let shown = false;
  await assert.rejects(githubBrowserToken({ clientId, onDeviceCode: () => { shown = true; } }, fixture), /valid device code/);
  assert.equal(shown, false);
  assert.equal(fixture.requests.length, 1);
});

test('device polling stops on cancellation, denial or local expiry', async () => {
  const aborted = browserFixture([device]);
  const abort = new AbortController();
  await assert.rejects(githubBrowserToken({ clientId, signal: abort.signal, onDeviceCode: () => abort.abort() }, aborted),
    /cancelled/);
  assert.equal(aborted.requests.length, 1);

  const denied = browserFixture([device, { error: 'access_denied', error_description: accessToken }]);
  await assert.rejects(githubBrowserToken({ clientId, onDeviceCode: () => {} }, denied), /^Error: GitHub sign-in was denied\.$/);
  assert.equal(denied.requests.length, 2);

  const expired = browserFixture([{ ...device, expires_in: 6 }, { error: 'authorization_pending' }]);
  await assert.rejects(githubBrowserToken({ clientId, onDeviceCode: () => {} }, expired), /expired/);
  assert.equal(expired.requests.length, 2);
});
