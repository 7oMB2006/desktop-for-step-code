import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { marketplaceEnvironments } from '../.github/actions/verify-github-marketplace-https/verify.mjs';

const scratch = '/ci/market-scratch';
const loginHome = '/Users/runner';
const runner = { PATH: '/toolchain', LANG: 'en_US.UTF-8', HOME: '/inherited/home', USERPROFILE: '/inherited/profile',
  XDG_CONFIG_HOME: '/inherited/config', GH_TOKEN: 'not-for-fixture', GIT_CONFIG_GLOBAL: '/inherited/gitconfig',
  HTTPS_PROXY: 'not-for-fixture', DESKTOP_TEST_USER_DATA: '/inherited/desktop', ELECTRON_RUN_AS_NODE: '1' };

test('only packaged macOS verifier gets the native login home', () => {
  const mac = marketplaceEnvironments(runner, scratch, 'darwin', () => loginHome);
  const windows = marketplaceEnvironments(runner, scratch, 'win32', () => assert.fail('Windows needs no native home lookup'));
  const isolated = {
    PATH: runner.PATH, LANG: runner.LANG, HOME: scratch, USERPROFILE: scratch, XDG_CONFIG_HOME: scratch,
  };
  assert.deepEqual(windows.verifier, { ...isolated, APPDATA: join(scratch, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(scratch, 'AppData', 'Local') });
  assert.deepEqual(mac.verifier, { ...isolated, HOME: loginHome });
  assert.deepEqual(mac.git, windows.git);
  assert.deepEqual(mac.git, { ...isolated, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig'),
    GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'https', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
    NETRC: join(scratch, '.netrc') });
});

test('packaged macOS verification refuses an invalid native login home', () => {
  for (const home of ['', 'relative/home', scratch])
    assert.throws(() => marketplaceEnvironments(runner, scratch, 'darwin', () => home), /native macOS login home/);
});
