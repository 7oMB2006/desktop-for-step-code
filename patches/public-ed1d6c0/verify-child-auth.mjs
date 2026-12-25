// Run from Desktop against the patched source. No provider or daily profile is needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp } from '../../Desktop/scripts/test-profile.mjs';

assert.equal(process.version, 'v24.16.0');
const source = resolve(process.argv[2], 'packages/coding-agent/src');
const tsx = pathToFileURL(createRequire(new URL('../../Desktop/package.json', import.meta.url)).resolve('tsx')).href;
const home = await mkdtemp(join(tmpdir(), 'dfsc-child-auth-'));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|comspec|pathext|windir)$/i.test(key))),
  HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home, APPDATA: home, LOCALAPPDATA: home,
  STEPCODE_DISABLE_TELEMETRY: '1', STEP_CLIENT: 'desktop-for-step-code', STEPCODE_STORAGE_ROOT_DIR: home,
  STEPCODE_AUTH_PATH: join(home, 'auth.json'), STEPCODE_DESKTOP_AUTH_PATH: join(home, 'auth.json'),
  STEPCODE_DESKTOP_AUTH_DATA: JSON.stringify({ fixture: { type: 'api_key', key: 'sample' } }),
  DESKTOP_SESSION_TOKEN: 'fixture', DESKTOP_SESSION_URL: 'fixture',
};
// Auth modules consume the environment once at import. Use separate processes for both sides.
const child = `
  import assert from 'node:assert/strict';
  import { readDesktopAuthData } from '${pathToFileURL(join(source, 'core/auth-storage.ts')).href}';
  assert.ok(readDesktopAuthData().fixture.key === 'sample');
  for (const key of ['DESKTOP_SESSION_TOKEN', 'DESKTOP_SESSION_URL', 'STEPCODE_DESKTOP_AUTH_DATA', 'STEPCODE_DESKTOP_AUTH_PATH'])
    assert.ok(!(key in process.env), key);
`;
const parent = `
  import assert from 'node:assert/strict';
  import { execFileSync } from 'node:child_process';
  import { buildSubagentChildEnv } from '${pathToFileURL(join(source, 'features/subagent/rpc-adapter.ts')).href}';
  const spawnEnv = () => buildSubagentChildEnv({ agent: { name: 'general' }, cwd: process.cwd(), task: 'fixture' },
    { command: process.execPath, args: [] });
  execFileSync(process.execPath, ['--import', '${tsx}', '--input-type=module', '-e', ${JSON.stringify(child)}],
    { env: spawnEnv(), stdio: 'inherit', windowsHide: true, timeout: 30000 });
  process.env.STEPCODE_AUTH_PATH += '.other';
  assert.throws(spawnEnv, /Unexpected Desktop credential path/);
`;
execFileSync(process.execPath, ['--import', tsx, '--input-type=module', '-e', parent],
  { cwd: home, env, stdio: 'inherit', windowsHide: true, timeout: 60000 });
console.log('Child auth: in-memory handoff, broker removal, payload consumption and path binding passed');
