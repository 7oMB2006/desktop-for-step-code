import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ResidentRuntime } from '../electron/resident-runtime';
import { isolatedEnvironment } from '../electron/runtime';

test('legacy BVR Follow DFSC declines resident open; independent mode can share a host without a session PID', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-resident-bvr-'));
  const config = join(profile, 'bvr', 'config.json');
  const entry = join(profile, 'fixture.cjs');
  const runtime = new ResidentRuntime(profile, 'unused-helper', 'unused-verifier');
  const transports: ReturnType<ResidentRuntime['create']>[] = [];
  t.after(async () => {
    try {
      await Promise.all(transports.map(rpc => rpc.stop()));
      await runtime.stopEmpty();
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  await mkdir(join(profile, 'bvr'));
  await writeFile(entry, `
    const { createInterface } = require('node:readline');
    createInterface({ input: process.stdin }).on('line', line => {
      const { op, id, job, key, generation, command } = JSON.parse(line);
      const reply = op === 'rpc'
        ? { op: 'rpc', key, generation, message: { type: 'response', success: true, id: command.id, data: process.pid } }
        : { op: 'result', id, ok: true, data: op === 'open' ? { pid: process.pid, job, sessionId: key } : { active: 0, job } };
      process.stdout.write(JSON.stringify(reply) + '\\n');
    });
  `);
  const attempt = (runtimeId: string) => {
    const rpc = runtime.create(() => {});
    transports.push(rpc);
    const env = { ...isolatedEnvironment(profile), DESKTOP_SESSION_URL: 'fixture', DESKTOP_SESSION_TOKEN: 'fixture' };
    const bound = rpc.openBound!({ node: process.execPath, entry, cwd: profile, env, runtimeId, systemPolicy: '', remote: false });
    return { rpc, bound };
  };
  await writeFile(config, JSON.stringify({ schemaVersion: 2, mode: 'dfsc', hostAccess: 'confirm' }));
  const follow = attempt('follow');
  assert.equal(await follow.bound, false, 'openBound returns false so SessionRuntimes starts the dedicated CLI');
  assert.equal(follow.rpc.isResident, false);
  await assert.rejects(stat(join(profile, 'sessions')), { code: 'ENOENT' }, 'no resident host was started');

  await writeFile(config, JSON.stringify({ schemaVersion: 2, mode: 'independent' }));
  const a = attempt('a'), b = attempt('b');
  assert.deepEqual(await Promise.all([a.bound, b.bound]), [true, true]);
  const [hostA, hostB] = await Promise.all([a.rpc.request('pid', {}, 5000), b.rpc.request('pid', {}, 5000)]);
  assert.ok(Number.isSafeInteger(hostA) && hostA > 0);
  assert.equal(hostA, hostB);
  assert.equal(a.rpc.pid, undefined);
  assert.equal(b.rpc.pid, undefined);
});
