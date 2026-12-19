import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RpcProcess, isolatedEnvironment } from '../electron/runtime';
import { accountRefresh } from '../electron/account-session';

test('staged browser sign-in separates the account session and refreshes via the pinned provider', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-oauth-fixture-'));
  const env = isolatedEnvironment(root);
  const preload = `globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.origin !== 'https://platform.stepfun.ai') throw new Error('Unexpected origin');
    if (url.pathname.endsWith('/init')) return Response.json({flow_id:'a'.repeat(32),poll_interval_sec:1,
      expires_at:Math.floor(Date.now()/1000)+60});
    if (!url.pathname.includes('/poll/')) throw new Error('Unexpected route');
    return Response.json({state:'ready',uid:'fixture',credential:{api_key:'model-only',login:{
      access_token:'session-only',refresh_token:'refresh-only',app_id:'fixture',device_id:'device',expires_in:900}}});
  }`;
  const events: unknown[] = [];
  const admin = new RpcProcess(event => events.push(event));
  try {
    admin.start(resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node'), resolve('runtime/admin.mjs'), root,
      { ...env, STEPCODE_DESKTOP_AUTH_PATH: env.STEPCODE_AUTH_PATH, STEPCODE_DESKTOP_AUTH_DATA: '{}',
        NODE_OPTIONS: `--import=data:text/javascript;base64,${Buffer.from(preload).toString('base64')}` });
    const { credentials, accountSession } = await admin.request('login', { profile: 'step_plan_oversea', includeSession: true });
    assert.equal(credentials.step.access, 'model-only');
    assert.equal(accountSession.accessToken, 'session-only');
    assert.doesNotMatch(JSON.stringify([credentials, events]), /session-only|refresh-only/);
    const renew = accountRefresh(resolve('runtime'), async (url, init) => {
      assert.equal(new URL(String(url)).origin, 'https://platform.stepfun.ai');
      assert.equal(init?.redirect, 'error');
      return Response.json({ accessToken: { mode: 2, raw: 'renewed', duration: 1800 } });
    });
    const updated = await renew(accountSession);
    assert.equal(updated?.accessToken, 'renewed');
    assert.equal(updated?.refreshToken, 'refresh-only');
    const expired = accountRefresh(resolve('runtime'), async () => Response.json({ accessToken: { mode: 1, raw: 'anonymous' } }));
    assert.equal(await expired(accountSession), null);
    await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(root, 'step-login.json')), { code: 'ENOENT' });
  } finally { await admin.stop(); }
});

test('staged Step login persists the access credential in readable auth.json', async () => {
  const { writeStepLoginCredential, logoutStepCredentials } = await import(
    pathToFileURL(resolve('runtime/step/dist/bundle/index.js')).href
  );
  const root = await mkdtemp(join(tmpdir(), 'desktop-step-auth-fixture-'));
  const authPath = join(root, 'auth.json');
  const legacyPath = join(root, 'legacy-auth.json');
  const marker = 'fixture-only-never-a-live-key';

  await writeStepLoginCredential({ authPath, profile: 'platform_cn', apiKey: marker });
  const persisted = JSON.parse(await readFile(authPath, 'utf8'));
  assert.equal(persisted.step.access, marker);
  assert.equal(persisted.step.type, 'oauth');

  await logoutStepCredentials({ nativePath: authPath, legacyPath, env: {} });
  const afterLogout = JSON.parse(await readFile(authPath, 'utf8'));
  assert.equal(afterLogout.step, undefined);
});

test('desktop-managed credentials stay in child memory and never create auth.json', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-step-memory-fixture-'));
  const authPath = join(root, 'auth.json');
  const marker = 'fixture-only-memory-key';
  const env = {
    ...isolatedEnvironment(root),
    STEPCODE_DESKTOP_AUTH_PATH: authPath,
    STEPCODE_DESKTOP_AUTH_DATA: '{}',
  };
  const admin = new RpcProcess(() => {});
  try {
    admin.start(resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node'), resolve('runtime/admin.mjs'), root, env);
    const saved = await admin.request('login', { profile: 'platform_cn', key: marker });
    assert.equal(saved.step?.access, marker, `Saved provider IDs: ${Object.keys(saved).join(', ')}`);
    await assert.rejects(readFile(authPath), { code: 'ENOENT' });
    const cleared = await admin.request('logout');
    assert.equal(cleared.step, undefined);
    await assert.rejects(readFile(authPath), { code: 'ENOENT' });
  } finally { await admin.stop(); }
});
