// Native staged-host acceptance: Node 24, Linux x64 or macOS arm64. No SSH service or model credentials.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, symlink } from 'node:fs/promises';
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
  return { epoch, call: (op, args) => call(op, { epoch, ...args }) };
}
async function stop(host) {
  await host.call('host.stop');
  for (let i = 0; i < 100 && await present(); i++) await wait(50);
  assert(!await present(), 'Managed host did not drain');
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
  await stop(d);
  console.log('Managed deployment, digest refusal, registration, concurrent attach, stop, restart, startup rollback and bundle switch passed');
} finally {
  for (const client of clients) client.kill();
  if (await present()) {
    try { await stop(await link(true)); } catch { retainTestProfile(home); throw new Error('Could not confirm fixture shutdown'); }
  }
  await Promise.all([...clients].map(client => once(client, 'close')));
  await removeTestProfile(home);
}
