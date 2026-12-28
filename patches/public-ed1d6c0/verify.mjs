// Run from Desktop with node --import tsx ../patches/public-ed1d6c0/verify.mjs <checkout>.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp } from '../../Desktop/scripts/test-profile.mjs';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { accountRefresh } from '../../Desktop/electron/account-session.ts';
import { permissionFromStatus } from '../../Desktop/electron/permission-status.ts';
import { verifySessionHooks } from './verify-session-hooks.mjs';
import { verifyResident } from './verify-resident.mjs';

const desktop = fileURLToPath(new URL('../../Desktop/', import.meta.url));
assert.equal(process.version, 'v24.16.0', 'Run with the pinned Desktop Node version');
const require = createRequire(join(desktop, 'package.json'));
const { build } = require('esbuild');
const upstream = resolve(process.argv[2]);
assert.ok(process.argv.length === 3 || (process.argv.length === 4 && ['--tasks', '--interactions', '--storage', '--usage', '--models', '--web', '--upgrade', '--contracts'].includes(process.argv[3])));
execFileSync(process.execPath, [fileURLToPath(new URL('replay.mjs', import.meta.url)), upstream, '--verify'],
  { stdio: 'inherit', windowsHide: true });
const source = join(upstream, 'packages/coding-agent');
const client = createRequire(join(source, 'package.json'));
const profile = await mkdtemp(['--upgrade', '--contracts'].includes(process.argv[3])
  ? join(dirname(upstream), 'dfsc-upgrade-') : join(tmpdir(), 'dfsc-foundation-'));
const runtime = join(profile, 'runtime');
const bundle = join(runtime, 'step/dist/bundle');
const node = join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
const candidate = JSON.parse(await readFile(new URL('manifest.json', import.meta.url), 'utf8'));
const parent = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|comspec|pathext|windir)$/i.test(key))),
  HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
  TEMP: profile, TMP: profile, TMPDIR: profile, STEPCODE_DISABLE_TELEMETRY: '1',
};
await cp(process.execPath, node);
// Only the ephemeral test runtime advertises this protocol, tied to the verified source tree.
await writeFile(join(runtime, 'manifest.json'), JSON.stringify({ candidate: true, evaluationOnly: true,
  commit: candidate.upstreamCommit, tree: candidate.pluginBridge.patchedTree, patches: ['desktop-async-startup',
    ...(process.argv[3] === '--contracts' ? ['desktop-plugin-management', 'desktop-plugin-host-launch', 'desktop-plugin-mcp-reload'] : []),
    ...(process.argv[3] === '--web' ? ['desktop-web-search', 'desktop-web-takeover'] : []),
    ...(process.argv[3] === '--models' ? ['desktop-ultra-effort', 'desktop-gemini-api'] : []),
    ...(process.argv[3] === '--usage' ? ['desktop-usage-ledger', 'desktop-usage-recency'] : [])] }));
await cp(join(desktop, 'tests/fixtures/startup-mcp.mjs'), join(profile, 'tests/fixtures/startup-mcp.mjs'));
await cp(join(source, 'dist'), join(runtime, 'step/dist'), { recursive: true });
await cp(join(source, 'package.json'), join(runtime, 'step/package.json'));
await cp(join(source, 'README.md'), join(runtime, 'step/README.md'));
for (const name of ['jiti', '@silvia-odwyer/photon-node']) {
  let dir = dirname(client.resolve(name));
  while (JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  })).name !== name) {
    assert.notEqual(dirname(dir), dir);
    dir = dirname(dir);
  }
  await cp(dir, join(runtime, 'step/node_modules', name), { recursive: true, dereference: true });
}
for (const name of ['admin.mjs', 'subagent-definitions.mjs', 'session-search.mjs', 'session-history.mjs',
  'steppage-config.mjs', 'usage-overview.mjs', 'usage-ledger.cjs', 'usage-ledger-overview.mjs']) {
  await cp(join(desktop, 'electron', name), join(runtime, name));
}
for (const [name, input] of [
  ['account-refresh', join(upstream, 'packages/providers/src/step-provider/login-refresh.ts')],
  ['project-instructions', join(desktop, 'electron/project-instructions-extension.ts')],
  ['compaction-configuration', join(desktop, 'electron/compaction-configuration.ts')],
]) {
  await build({ entryPoints: [input], outfile: join(runtime, `${name}.mjs`),
    bundle: true, platform: 'node', format: 'esm', target: 'node24' });
}

const prelude = code => `--import=data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
if (process.argv[3] === '--contracts') {
  const { verifyContracts } = await import('./verify-contracts.mjs');
  for (const name of ['capability-admin', 'capability-failure', 'marketplace-refresh', 'capability-settings',
    'plugin-hooks', 'hooks-schema', 'hook-runtime-schema', 'plugin-files', 'plugin-read-scope', 'plugin-release',
    'theme-composition', 'plugin-update', 'plugin-schema-update', 'plugin-configuration']) {
    await cp(join(desktop, `electron/${name}.mjs`), join(runtime, `${name}.mjs`));
  }
  await cp(join(desktop, 'electron/windows-runtime-job.ps1'), join(runtime, 'windows-runtime-job.ps1'));
  await verifyContracts({ runtime, profile, parent, prelude, candidate, desktop, tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--upgrade') {
  const { verifyUpgrade } = await import('./verify-upgrade.mjs');
  await verifyUpgrade({ runtime, profile, parent, prelude, candidate });
} else if (process.argv[3] === '--web') {
  const { verifyWeb } = await import('./verify-web.mjs');
  await verifyWeb({ desktop, runtime, node, bundle, parent, profile, prelude, tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--models') {
  const { verifyModels } = await import('./verify-models.mjs');
  await verifyModels({ desktop, upstream, node, bundle, parent, profile, prelude, tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--usage') {
  const { verifyUsage } = await import('./verify-usage.mjs');
  await verifyUsage({ desktop, runtime, node, bundle, parent, profile, prelude, tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--storage') {
  const { verifyStorage } = await import('./verify-storage.mjs');
  await verifyStorage({ desktop, runtime, node, bundle, parent, profile, build, tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--interactions') {
  const { verifyInteractions } = await import('./verify-interactions.mjs');
  await verifyInteractions({ desktop, upstream, runtime, node, bundle, parent, profile, prelude,
    tsx: pathToFileURL(require.resolve('tsx')).href });
} else if (process.argv[3] === '--tasks') {
  const { verifyTasks } = await import('./verify-tasks.mjs');
  await verifyTasks({ desktop, upstream, runtime, candidate, parent, profile, tsx: pathToFileURL(require.resolve('tsx')).href });
} else {
  await verifyFoundation();
}

async function verifyFoundation() {
const root = join(profile, 'managed');
const workspace = join(profile, 'workspace with spaces');
await mkdir(root);
await mkdir(workspace);
const base = isolatedEnvironment(root, parent);
const managed = { ...base, STEPCODE_DISABLE_TELEMETRY: '1', STEPCODE_DESKTOP_AUTH_PATH: base.STEPCODE_AUTH_PATH,
  STEPCODE_DESKTOP_AUTH_DATA: '{}' };
await verifyResident({ desktop, runtime, node, bundle, profile, parent, prelude });
await verifySessionHooks({ node, bundle, parent, profile, prelude });
const helpRoot = join(profile, 'help');
await mkdir(helpRoot);
const help = execFileSync(node, [join(bundle, 'step.js'), '--help'], { cwd: helpRoot,
  env: { ...isolatedEnvironment(helpRoot, parent), STEPCODE_DISABLE_TELEMETRY: '1',
    NODE_OPTIONS: prelude('globalThis.fetch = async () => { throw new Error("offline") }') },
  encoding: 'utf8', timeout: 15000, windowsHide: true });
assert.match(help, /--mode/);
const sentinel = JSON.stringify({ step: { type: 'oauth', access: 'disk-only', profile: 'step_plan' } });
const protectedPaths = ['auth.json', 'step-login.json', 'legacy-auth.json', 'agent/oauth.json'].map(name => join(root, name));
await mkdir(join(root, 'agent'));
for (const path of protectedPaths) await writeFile(path, sentinel);
const checkDisk = async () => {
  for (const path of protectedPaths) assert.equal(await readFile(path, 'utf8'), sentinel);
  await assert.rejects(readFile(join(root, 'agent/auth.json')), { code: 'ENOENT' });
};
for (const [profileId, domain, keyProfile] of [['step_plan', 'com', 'platform_cn'], ['step_plan_oversea', 'ai', 'platform_oversea']]) {
  const events = [];
  const admin = new RpcProcess(event => events.push(event));
  const mock = `const statuses = [200, 401, 403, 503, 200];
    globalThis.fetch = async input => {
      const url = new URL(input);
      if (url.pathname.endsWith('/v1/models')) {
        if (url.hostname !== 'api.stepfun.${domain}') throw new Error('Wrong model region');
        return Response.json({data:[]}, {status:statuses.shift()});
      }
      if (url.origin !== 'https://platform.stepfun.${domain}') throw new Error('Wrong login region');
      if (url.pathname.endsWith('/init')) return Response.json({flow_id:'a'.repeat(32),poll_interval_sec:1,
        expires_at:Math.floor(Date.now()/1000)+60});
      if (!url.pathname.includes('/poll/')) throw new Error('Unexpected login route');
      return Response.json({state:'ready',uid:'sample-user',credential:{api_key:'model-only',login:{
        access_token:'session-only',refresh_token:'refresh-only',app_id:'fixture',device_id:'device',expires_in:900}}});
    }`;
  try {
    admin.start(node, join(runtime, 'admin.mjs'), workspace, { ...managed, NODE_OPTIONS: prelude(mock) });
    const account = async () => (await admin.request('settings', { cwd: workspace })).account;
    assert.equal((await account()).loggedIn, false);
    const { credentials, accountSession } = await admin.request('login', { profile: profileId, includeSession: true });
    assert.equal(credentials.step.access, 'model-only');
    assert.equal(accountSession.profile, profileId);
    for (const validity of ['valid', 'invalid', 'invalid', 'unavailable']) {
      assert.deepEqual(await account(), { loggedIn: true, profile: profileId, validity, userId: 'sample-user' });
    }
    const refresh = accountRefresh(runtime, async (url, init) => {
      assert.equal(String(url), `https://platform.stepfun.${domain}/ucenter/passport/step.openapi.ucenter_passport_api.PassportService/RefreshToken`);
      assert.equal(init.redirect, 'error');
      assert.equal(init.method, 'POST');
      return Response.json({ accessToken: { mode: 2, raw: 'renewed', duration: 1800 } });
    });
    assert.equal((await refresh(accountSession)).accessToken, 'renewed');
    await assert.rejects(accountRefresh(runtime, async () => new Response(null, { status: 403 }))(accountSession),
      /Account refresh unavailable/);
    assert.equal((await admin.request('logout')).step, undefined);
    await admin.request('login', { profile: keyProfile, key: 'fixture-key' });
    assert.deepEqual(await account(), { loggedIn: true, profile: keyProfile, validity: 'valid' });
    assert.equal((await admin.request('logout')).step, undefined);
    assert.equal((await account()).loggedIn, false);
    assert.doesNotMatch(JSON.stringify([credentials, events]), /disk-only|session-only|refresh-only/);
  } finally { await admin.stop(); }
  await checkDisk();
  console.log(`${profileId} and ${keyProfile}: account, refresh, isolation passed`);
}

for (const invalid of [{ STEPCODE_DESKTOP_AUTH_PATH: join(root, 'other.json') },
  { STEPCODE_DESKTOP_AUTH_DATA: '{"sensitive-marker"' }, { STEPCODE_DESKTOP_AUTH_DATA: '[]' }]) {
  const result = spawnSync(node, [join(bundle, 'index.js')], {
    cwd: workspace, env: { ...managed, ...invalid }, windowsHide: true, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid Desktop credential/);
  assert.doesNotMatch(result.stderr, /sensitive-marker/);
}
const second = join(profile, 'second workspace');
await mkdir(second);
await mkdir(join(root, 'plugins'));
await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
const fixture = join(desktop, 'tests/fixtures/mcp-credential-server.mjs');
const servers = ['bare', 'explicit'].map(name => `[mcp_servers.${name}]
command = ${JSON.stringify(node)}
args = ${JSON.stringify([fixture, join(root, `${name}.json`)])}
${name === 'explicit' ? 'env = { STEP_API_KEY = "fixture-independent-step", STEPFUN_API_KEY = "fixture-independent-stepfun" }' : ''}`);
await writeFile(join(root, 'config.toml'), `[telemetry]
enabled = false
[mcp_servers.steppage__steppage]
enabled = false
${servers.join('\n')}\n`);
let turn = 0;
const model = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages } = JSON.parse(body);
  const tool = messages.at(-1).role !== 'tool';
  const delta = tool ? { tool_calls: [{ index: 0, type: 'function', id: `write-${turn}`,
    function: { name: 'write_file', arguments: JSON.stringify({ path: 'proof.txt', content: `turn-${turn}` }) } }] }
    : { role: 'assistant', content: 'done' };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ id: `chunk-${turn}`, object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
const waitFor = async (predicate, message) => {
  const end = Date.now() + 15000;
  while (!await predicate()) {
    if (Date.now() > end) throw new Error(message);
    await delay(50);
  }
};
const events = [];
const confirmations = [];
const rpc = new RpcProcess(event => {
  events.push(event);
  if (event.method === 'confirm') {
    confirmations.push(turn);
    rpc.respond({ id: event.id, confirmed: turn === 2 });
  }
});
await new Promise(done => model.listen(0, '127.0.0.1', done));
try {
  const origin = `http://127.0.0.1:${model.address().port}`;
  const config = join(root, 'models.json');
  await writeFile(config, JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture', providers: {
    fixture: { baseUrl: `${origin}/v1`, api: 'openai-completions', apiKey: 'fixture-only',
      models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 2048 }] },
  } }));
  const credential = { type: 'oauth', profile: 'step_plan', access: 'dfsc-account-fixture-private',
    refresh: 'fixture-refresh', expires: Number.MAX_SAFE_INTEGER };
  const mock = `const send = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input.url ?? input);
      if (url.origin === '${origin}') return send(input, init);
      return Response.json({data:[]});
    }`;
  rpc.start(node, join(bundle, 'step.js'), workspace, { ...managed, STEPCODE_CONFIG_PATH: config,
    DESKTOP_SESSION_TOKEN: 'fixture-collaboration-private', STEPCODE_DESKTOP_AUTH_DATA: JSON.stringify({ step: credential }),
    NODE_OPTIONS: prelude(mock) }, ['--provider', 'fixture', '--model', 'fixture', '--include-live-events']);
  await rpc.request('get_state');
  const preset = () => events.map(permissionFromStatus).filter(Boolean).at(-1);
  assert.equal(preset(), 'ask');
  for (const name of ['bare', 'explicit']) {
    const file = join(root, `${name}.json`);
    await waitFor(() => readFile(file, 'utf8').then(Boolean, () => false), `MCP ${name} did not start`);
    const report = JSON.parse(await readFile(file, 'utf8'));
    for (const flags of [report.parent, report.descendant]) {
      const explicit = name === 'explicit';
      assert.deepEqual(flags, { accountPresent: false, desktopAuthPresent: false, collaborationPresent: false,
        stepPresent: explicit, stepfunPresent: explicit, independentStep: explicit, independentStepfun: explicit,
        legacySentinel: false });
    }
  }
  console.log('Managed MCP and descendants: no implicit credential, explicit keys preserved');
  const write = async () => {
    turn++;
    const start = events.length;
    await rpc.request('prompt', { message: `Write proof ${turn}` });
    await waitFor(() => events.slice(start).some(event => event.type === 'agent_end'), `Turn ${turn} incomplete`);
  };
  await write();
  assert.deepEqual(confirmations, [1]);
  await assert.rejects(readFile(join(workspace, 'proof.txt')), { code: 'ENOENT' });
  await write();
  assert.deepEqual(confirmations, [1, 2]);
  assert.equal(await readFile(join(workspace, 'proof.txt'), 'utf8'), 'turn-2');
  const { sessionFile } = await rpc.request('get_state');
  assert.ok(sessionFile);
  await rpc.request('new_session');
  await assert.rejects(rpc.request('switch_session', { sessionPath: sessionFile, cwdOverride: 'relative' }), /absolute/);
  await rpc.request('switch_session', { sessionPath: sessionFile, cwdOverride: second });
  await rpc.request('prompt', { message: '/permissions approve-for-me' });
  assert.equal(preset(), 'approve-for-me');
  await write();
  assert.deepEqual(confirmations, [1, 2]);
  assert.equal(await readFile(join(second, 'proof.txt'), 'utf8'), 'turn-3');
  assert.equal(await readFile(join(workspace, 'proof.txt'), 'utf8'), 'turn-2');
  assert.doesNotMatch(JSON.stringify(events), /dfsc-account-fixture-private|fixture-refresh|fixture-collaboration-private/);
} finally {
  model.closeAllConnections();
  model.close();
  await rpc.stop();
}
await checkDisk();
console.log('RPC: Ask deny/allow, workspace override and explicit automatic approval passed');

// The tests resolve runtime/ relative to cwd. Never stage over a Desktop installation.
execFileSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '--test',
  '--test-concurrency=1', ...['runtime-startup', 'auth-vault', 'permission-status', 'runtime', 'credential-persistence',
    'desktop-hook-bridge', 'extension-ui-cancellation', 'pending-messages', 'session-summary', 'resident-runtime']
    .map(name => join(desktop, `tests/${name}.test.ts`))],
{ cwd: profile, windowsHide: true, env: parent, stdio: 'inherit' });
}
