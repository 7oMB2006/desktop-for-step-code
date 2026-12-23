// Native staged-host acceptance: Node 24, Linux x64 or macOS arm64. No SSH service or model credentials.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { deploymentCommand, parseDeployment, probeDeployment } from '../electron/ssh-deploy.ts';

const archive = await readFile(process.argv[2]);
const target = `${process.platform}-${process.arch}`;
assert(['linux-x64', 'darwin-arm64'].includes(target) && process.getuid() !== 0);
const home = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-ssh-')));
const env = { PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8' };
const base = join(home, '.local/share/dfsc-ssh');
const socket = join(base, 'profile/dfsc.sock');
const project = join(home, '项目 A $(false)');
const other = join(home, 'Other;test');
const shell = (command, input) => spawnSync('/bin/sh', ['-c', command], { env, input, timeout: 90000 });
const probe = () => parseDeployment(shell(probeDeployment).stdout.toString());
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const upload = (bytes, previous, path = project, digest = hash(bytes)) => shell(deploymentCommand(target, digest, previous),
  Buffer.concat([Buffer.from(JSON.stringify({ digest, previous, path }) + '\n'), bytes]));
const clients = new Set();
const present = () => lstat(socket).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; });
async function link(attach = false) {
  const client = spawn(join(base, 'connect'), attach ? ['attach'] : [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  clients.add(client);
  client.once('close', () => clients.delete(client));
  const lines = createInterface({ input: client.stdout })[Symbol.asyncIterator]();
  const call = async (op, args = {}) => {
    const id = randomUUID();
    client.stdin.write(JSON.stringify({ id, op, args }) + '\n');
    const next = await lines.next();
    assert(!next.done, 'Unexpected bridge exit');
    const reply = JSON.parse(next.value);
    assert.equal(reply.id, id);
    if (!reply.ok) throw new Error(reply.error.code);
    return reply.value;
  };
  const { epoch, managed } = await call('hello');
  assert(managed);
  return { epoch, disconnect: () => client.kill(), call: (op, args) => call(op, { epoch, ...args }) };
}
async function stop(host) {
  await host.call('host.stop');
  for (let i = 0; i < 100 && await present(); i++) await wait(50);
  assert(!await present(), 'Managed host did not drain');
}
async function checkModelRequest(host, projectId) {
  const key = `fixture-${randomUUID()}`;
  const requests = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    requests.push({ path: req.url, authenticated: req.headers.authorization === `Bearer ${key}`,
      model: JSON.parse(Buffer.concat(body).toString()).model });
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk',
      created: 1, model: 'beta', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(chunk({ role: 'assistant', content: 'fixture delivered' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await host.call('models.save', { key, actionId: randomUUID(), api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: ['alpha', 'beta'] });
    const opened = await host.call('session.open', { projectId, actionId: randomUUID() });
    assert.equal(opened.model.id, 'alpha');
    const scope = { projectId, sessionId: opened.session.id };
    await host.call('session.model', { ...scope, turnId: null, actionId: randomUUID(), provider: 'dfsc-ssh-api', modelId: 'beta' });
    await host.call('session.submit', { ...scope, turnId: null, actionId: randomUUID(), message: 'DFSC fixture' });
    let state;
    for (let i = 0; i < 150; i++) {
      state = await host.call('session.state', scope);
      if (state.status !== 'running') break;
      await wait(100);
    }
    assert.deepEqual(requests, [{ path: '/v1/chat/completions', authenticated: true, model: 'beta' }]);
    assert.equal(state.status, 'idle');
    assert(JSON.stringify(state.messages).includes('fixture delivered'));
    assert(!JSON.stringify(state).includes(key));
  } finally { server.close(); server.closeAllConnections(); }
}

async function checkLogin(a, b, storage) {
  // Replace fetch only in this throwaway deployment, before the native SDK is imported.
  const script = join(base, 'current/ssh-model-admin.mjs');
  const original = await readFile(script, 'utf8');
  const offline = `
    globalThis.fetch = async (url, init) => {
      const { pathname, hostname } = new URL(url);
      if (pathname === '/api/stdhttp/v1/cli-login/init' && init.method === 'POST')
        return Response.json({ flow_id: 'fixture_flow', poll_interval_sec: 1, expires_at: Math.floor(Date.now()/1000)+120 });
      if (pathname === '/api/stdhttp/v1/cli-login/poll/fixture_flow' && init.method === 'GET')
        return Response.json(hostname.endsWith('.ai') ? { state: 'pending' } : { state: 'ready',
          credential: { api_key: 'fixture-step-key', login: { access_token: 'fixture-access', refresh_token: 'fixture-refresh',
            device_id: 'fixture-device', app_id: 'fixture-app', expires_in: 3600 } } });
      return new Response(null, { status: 400 });
    };
  `;
  const login = async (client, region = 'step_plan_oversea') => {
    const actionId = randomUUID();
    assert.deepEqual(await client.call('models.login', { actionId, region }), { flowId: 'fixture_flow' });
    return { actionId };
  };
  const settled = async (action, status) => {
    for (let i = 0; i < 150; i++) {
      const receipt = await b.call('operation.status', action);
      if (receipt.status === 'dispatched') { await wait(100); continue; }
      assert.deepEqual(receipt, { status });
      return;
    }
    assert.fail('Login did not settle');
  };
  await writeFile(script, offline + original);
  try {
    const pending = await login(a);
    await b.call('models.cancel', pending);
    await assert.rejects(b.call('models.status'), /busy/);
    await a.call('models.cancel', pending);
    await settled(pending, 'rejected');
    const transient = await link(true);
    const orphan = await login(transient);
    transient.disconnect();
    await settled(orphan, 'rejected');
    assert.deepEqual(await b.call('models.status'), { locked: false });
    await settled(await login(a, 'step_plan'), 'completed');
    assert.deepEqual(await b.call('models.status'), { step: 'step_plan', active: { provider: 'step', id: 'step-5' }, locked: false });
    assert.equal((await lstat(join(storage, 'step-login.json'))).mode & 0o777, 0o600);
    await a.call('models.remove', { actionId: randomUUID(), service: 'step' });
    assert.deepEqual(await b.call('models.status'), { locked: false });
    assert(!(await readFile(join(storage, 'auth.json'), 'utf8')).includes('fixture-step-key'));
  } finally { await writeFile(script, original); }
}
try {
  await Promise.all([mkdir(project), mkdir(other), mkdir(join(home, '.ssh'))]);
  await symlink(other, join(home, 'link'));
  assert.equal(probe().installed, 'none');
  assert.notEqual(upload(archive, undefined, project, '0'.repeat(64)).status, 0);
  assert.notEqual(upload(archive, undefined, home).status, 0);
  assert.equal(probe().installed, 'none');
  const first = upload(archive);
  assert.equal(first.status, 0, first.stderr.toString());
  assert.equal(probe().current, hash(archive));
  const [a, b] = await Promise.all([link(), link()]);
  assert.equal(a.epoch, b.epoch);
  const modelStatus = () => a.call('models.status');
  assert.deepEqual(await modelStatus(), { locked: false });
  const projectId = (await a.call('project.list'))[0].id;
  await assert.rejects(a.call('session.open', { projectId, actionId: randomUUID() }), /models-required/);
  assert.deepEqual(await modelStatus(), { locked: false });
  const key = `fixture-${randomUUID()}`;
  const api = { baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', models: ['alpha', 'beta'] };
  const save = { ...api, key, actionId: randomUUID() };
  await assert.rejects(a.call('models.save', { ...save, actionId: randomUUID(), baseUrl: 'http://example.invalid' }), /model-config/);
  await assert.rejects(a.call('models.save', { ...save, actionId: randomUUID(), key: '!unsafe' }), /model-config/);
  await assert.rejects(a.call('models.save', { ...save, actionId: randomUUID(), models: [key] }), /model-config/);
  await a.call('models.save', save);
  await a.call('models.save', save);
  assert.deepEqual(await b.call('models.status'), { api, active: { provider: 'dfsc-ssh-api', id: 'alpha' }, locked: false });
  const storage = join(base, 'profile/step');
  const auth = join(storage, 'auth.json');
  assert.equal((await lstat(auth)).mode & 0o777, 0o600);
  assert(!(await readFile(join(storage, 'models.json'), 'utf8')).includes(key));
  await assert.rejects(a.call('models.save', { ...save, actionId: randomUUID(), baseUrl: 'https://example.invalid' }), /model-config/);
  assert.deepEqual((await modelStatus()).api, api);
  await b.call('models.remove', { actionId: randomUUID(), service: 'api' });
  assert(!(await readFile(auth, 'utf8')).includes(key));
  assert.equal((await modelStatus()).api, undefined);
  await checkLogin(a, b, storage);
  assert.deepEqual((await a.call('project.browse', { path: '' })).folders.sort(), [project, other].sort());
  for (const path of [home, '/', join(home, '.ssh'), base, join(home, 'link')])
    await assert.rejects(a.call('project.register', { path, actionId: randomUUID() }), /host-failed/);
  const added = await a.call('project.register', { path: other, actionId: randomUUID() });
  assert.equal((await b.call('project.catalog'))[1].id, added.id);
  await stop(a);
  const detached = spawnSync(join(base, 'connect'), ['attach'], { env, timeout: 5000 });
  assert.notEqual(detached.status, 0);
  assert(!await present());
  const c = await link();
  assert.notEqual(c.epoch, a.epoch);
  assert.equal((await c.call('project.list'))[1].cwd, other);
  // A different gzip timestamp produces another valid artifact without changing its program.
  const next = Buffer.from(archive);
  next[4] ^= 1;
  const terminal = await c.call('terminal.create', { projectId: added.id, actionId: randomUUID(), cols: 80, rows: 24 });
  await assert.rejects(c.call('host.stop'), /host-busy/);
  assert.notEqual(upload(next, hash(archive)).status, 0);
  assert.equal(probe().current, hash(archive));
  assert.equal((await link()).epoch, c.epoch);
  await c.call('terminal.close', { projectId: added.id, terminalId: terminal.id });
  // Force a failure in serve after activation, not in archive validation or the PTY preflight.
  const broken = join(home, '.broken-runtime');
  await mkdir(broken);
  const unpack = spawnSync('/usr/bin/tar', ['-xzf', '-', '-C', broken], { env, input: archive });
  assert.equal(unpack.status, 0, unpack.stderr.toString());
  await rename(join(broken, 'step/dist/bundle/step.js'), join(broken, 'missing-entry'));
  const pack = spawnSync('/usr/bin/tar', ['-czf', '-', '-C', broken, '.'],
    { env: { ...env, COPYFILE_DISABLE: '1' }, maxBuffer: archive.length * 2 });
  assert.equal(pack.status, 0, pack.stderr.toString());
  assert.notEqual(upload(pack.stdout, hash(archive)).status, 0);
  assert.equal(probe().current, hash(archive));
  const recovered = await link(true);
  assert.notEqual(recovered.epoch, c.epoch);
  assert.equal((await recovered.call('project.list'))[1].id, added.id);
  const updated = upload(next, hash(archive));
  assert.equal(updated.status, 0, updated.stderr.toString());
  assert.equal(probe().current, hash(next));
  const d = await link();
  assert.equal((await d.call('project.list'))[1].id, added.id);
  await checkModelRequest(d, projectId);
  await stop(d);
  console.log('Managed deployment, registration, concurrent attach, stop, rollback, offline login/cancellation and loopback model selection passed');
} finally {
  for (const client of clients) client.kill();
  if (await present()) {
    try { await stop(await link(true)); } catch { retainTestProfile(home); throw new Error('Could not confirm fixture shutdown'); }
  }
  await Promise.all([...clients].map(client => once(client, 'close')));
  await removeTestProfile(home);
}
