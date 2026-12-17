import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const [output, ...extra] = process.argv.slice(2);
assert.equal(`${process.platform}-${process.arch}`, 'darwin-arm64', 'Requires native Apple Silicon');
assert.ok(output && isAbsolute(output) && !extra.length, 'Pass a new absolute evidence file');
const fixtureEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

// This is an OS control, not a candidate CLI. Descendants can be reclaimed by
// the verifier's loopback channel even when group or ancestry cannot.
const responder = `
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');
const socket = createConnection({ host: '127.0.0.1', port: Number(process.argv[1]) });
const input = createInterface({ input: socket });
const reply = nonce => socket.write(JSON.stringify({ nonce, pid: process.pid }) + '\\n');
input.on('line', reply);
setTimeout(() => process.exit(2), 30_000).unref();
socket.once('connect', () => reply('ready'));
`;
const leader = `
const { spawn } = require('node:child_process');
const worker = spawn(process.execPath, ['-e', ${JSON.stringify(responder)}, process.argv[1]], {
  detached: process.argv[2] === 'separate', stdio: 'ignore',
});
worker.once('error', () => { process.exitCode = 1; });
worker.once('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
`;

function bounded(promise, description) {
  let timeout;
  return Promise.race([promise, new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`Timed out: ${description}`)), 5000);
  })]).finally(() => clearTimeout(timeout));
}

async function own(script, ...args) {
  const server = createServer();
  server.maxConnections = 1;
  let peer;
  const connection = once(server, 'connection').then(([socket]) => {
    socket.on('error', () => socket.destroy());
    const closed = new Promise(resolve => socket.once('close', resolve));
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    return peer = { socket, lines, closed };
  });
  void connection.catch(() => {});
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const child = spawn(process.execPath, ['-e', script, String(server.address().port), ...args], {
    detached: true, stdio: 'ignore', env: fixtureEnv,
  });
  let launchError;
  child.on('error', error => { launchError = error; });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  return {
    child, closed,
    async receive(nonce, ping = false) {
      const { socket, lines } = await bounded(connection, 'controlled process to connect');
      if (ping) socket.write(`${nonce}\n`);
      const line = await bounded(lines.next(), `controlled process to answer ${nonce}`);
      if (launchError) throw launchError;
      assert.equal(line.done, false, `Process closed before ${nonce}`);
      const frame = JSON.parse(line.value);
      assert.equal(frame.nonce, nonce);
      assert.ok(Number.isSafeInteger(frame.pid) && frame.pid > 1);
      return frame.pid;
    },
    async waitForChannelClose() {
      assert.ok(peer, 'The controlled process never connected');
      await bounded(peer.closed, 'controlled process channel to close');
    },
    async release() {
      const serverClosed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      if (peer) peer.socket.end();
      else if (child.exitCode === null && child.signalCode === null) child.kill();
      try {
        await bounded(Promise.all([serverClosed, closed]), 'close the owned process and its loopback channel');
      } finally {
        peer?.socket.destroy();
      }
    },
  };
}

function identity(pid) {
  const fields = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'ppid=,pgid='], {
    encoding: 'utf8', timeout: 2000, env: fixtureEnv,
  }).trim().split(/\s+/).map(Number);
  assert.equal(fields.length, 2);
  assert.ok(fields.every(value => Number.isSafeInteger(value) && value > 0));
  return { parent: fields[0], group: fields[1] };
}

async function verifyStopped(pid) {
  const deadline = performance.now() + 5000;
  do {
    const report = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], {
      encoding: 'utf8', timeout: 2000, env: fixtureEnv,
    });
    if (report.error) throw report.error;
    const state = report.stdout.trim();
    if ((report.status === 1 && !state && !report.stderr.trim()) || (report.status === 0 && state.startsWith('Z'))) return;
    assert.equal(report.status, 0, 'Unable to inspect the owned fixture PID');
    assert.ok(state, 'Missing fixture process state');
    await delay(20);
  } while (performance.now() < deadline);
  throw new Error(`Owned fixture PID ${pid} still runnable after cleanup`);
}

const fixtures = [];
const start = async (...args) => {
  const fixture = await own(...args);
  fixtures.push(fixture);
  return fixture;
};
let result;
let responders = [];
try {
  const ordinary = await start(leader, 'same');
  const separate = await start(leader, 'separate');
  const peer = await start(responder);
  const [ordinaryPid, separatePid, peerPid] = await Promise.all(
    [ordinary, separate, peer].map(fixture => fixture.receive('ready')));
  responders = [ordinaryPid, separatePid, peerPid];
  assert.equal(peerPid, peer.child.pid);
  assert.deepEqual(identity(ordinaryPid), { parent: ordinary.child.pid, group: ordinary.child.pid });
  assert.deepEqual(identity(separatePid), { parent: separate.child.pid, group: separatePid });
  assert.equal(identity(peerPid).group, peerPid);

  // The original group is checked while its own leader is alive. Do not
  // send a termination signal to a group whose original leader has exited.
  assert.equal(identity(ordinary.child.pid).parent, process.pid);
  process.kill(-ordinary.child.pid, 'SIGTERM');
  assert.deepEqual(await bounded(ordinary.closed, 'ordinary group leader exit'),
    { code: null, signal: 'SIGTERM' });
  await ordinary.waitForChannelClose();
  await verifyStopped(ordinaryPid);

  assert.equal(separate.child.kill('SIGKILL'), true);
  assert.deepEqual(await bounded(separate.closed, 'crash of the exact second leader'),
    { code: null, signal: 'SIGKILL' });
  assert.throws(() => process.kill(-separate.child.pid, 0), { code: 'ESRCH' },
    'The original group must have disappeared');
  assert.equal(await separate.receive('after-crash', true), separatePid);
  const survivor = identity(separatePid);
  assert.notEqual(survivor.parent, separate.child.pid, 'The live child no longer belongs to the old ancestry');
  assert.equal(survivor.group, separatePid);
  assert.equal(await peer.receive('peer-after-crash', true), peerPid);
  result = {
    scope: 'native-darwin-process-ownership-control-not-resident-acceptance',
    platform: process.platform, arch: process.arch, node: process.version,
    ordinaryGroupReclaimed: true, originalGroupDisappeared: true,
    separateDescendantStillAnswered: true, separateDescendantReparented: true,
    unrelatedPeerStillAnswered: true,
  };
} finally {
  // EOF reclaims only the responders connected to these specific channels.
  // Never signal orphan PIDs from the process table.
  await Promise.all(fixtures.map(fixture => fixture.release()));
  await Promise.all(responders.map(verifyStopped));
}
await writeFile(output, JSON.stringify({ ...result, ownedChannelsClosed: true, fixtureProcessesStopped: true }, null, 2) + '\n',
  { flag: 'wx' });
