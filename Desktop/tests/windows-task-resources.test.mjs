import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildWindowsResidentJob } from '../scripts/build-windows-resident-job.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const run = promisify(execFile);
const self = fileURLToPath(import.meta.url);
if (process.argv[2] === '--resource-leaf') {
  const server = createServer(socket => socket.end());
  server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ pid: process.pid, port: server.address().port })));
  process.stdin.once('data', () => server.close(() => process.exit(0)));
} else if (process.argv[2] === '--resource-fixture') {
  const leaf = spawn(process.execPath, [self, '--resource-leaf'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const reader = createInterface({ input: leaf.stdout });
  reader.once('line', value => {
    reader.close();
    const info = JSON.parse(value);
    console.log(JSON.stringify({ pid: process.pid, leafPid: info.pid, port: info.port }));
  });
  process.stdin.once('data', () => leaf.stdin.end('stop\n'));
  leaf.once('close', code => process.exit(code ?? 1));
} else {
  test('samples only a verified invocation Job and rejects stale process identity', {
    skip: process.platform !== 'win32', timeout: 60000,
  }, async () => {
    const profile = await mkdtemp(join(tmpdir(), 'dfsc-task-resources-'));
    const helper = join(profile, 'resident.exe');
    const sampler = join(profile, 'resources.exe');
    const ownerJob = `Local\\DFSC-${randomUUID()}`;
    const invocation = `Local\\DFSC-${randomUUID()}`;
    let keeper, launched, keeperClosed, launchedClosed, outside;
    const line = async stream => {
      const reader = createInterface({ input: stream });
      try { return (await once(reader, 'line'))[0]; } finally { reader.close(); }
    };
    try {
      await buildWindowsResidentJob(helper);
      const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
      await run(csc, ['/nologo', '/target:exe', '/platform:x64', `/out:${sampler}`,
        fileURLToPath(new URL('../electron/windows-task-resources.cs', import.meta.url))], { windowsHide: true });
      outside = createServer(socket => socket.end());
      await new Promise((ok, fail) => outside.once('error', fail).listen(0, '127.0.0.1', ok));
      const outsidePort = outside.address().port;
      keeper = spawn(helper, ['hold', ownerJob], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      keeperClosed = once(keeper, 'close');
      const ready = JSON.parse(await line(keeper.stdout));
      launched = spawn(helper, ['launch', ownerJob, String(ready.pid), ready.started, '--invocation', invocation,
        '--', process.execPath, self, '--resource-fixture'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      launchedClosed = once(launched, 'close');
      const child = JSON.parse(await line(launched.stdout));
      const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const started = (await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
        `[Diagnostics.Process]::GetProcessById(${child.pid}).StartTime.ToUniversalTime().ToFileTimeUtc()`],
      { windowsHide: true })).stdout.trim();
      assert.match(started, /^\d+$/);
      const sample = JSON.parse((await run(sampler, [invocation, String(child.pid), started], { windowsHide: true })).stdout);
      assert.ok(sample.memoryBytes > 1024 * 1024);
      assert.ok(sample.cpuPercent >= 0);
      assert.ok(sample.sampleDurationMs >= 250);
      assert.ok(sample.ports.includes(child.port));
      assert.ok(!sample.ports.includes(outsidePort));
      await assert.rejects(run(sampler, [invocation, String(child.pid), '1'], { windowsHide: true }));
      await assert.rejects(run(sampler, [invocation, String(process.pid), started], { windowsHide: true }));
      await assert.rejects(run(sampler, [`Local\\DFSC-${randomUUID()}`, String(child.pid), started], { windowsHide: true }));
      const duringExit = run(sampler, [invocation, String(child.pid), started], { windowsHide: true });
      duringExit.catch(() => {});
      await delay(100);
      launched.stdin.end('stop\n');
      await assert.rejects(duringExit);
      const [code] = await launchedClosed;
      assert.equal(code, 0);
      launched = undefined;
      keeper.stdin.end('release\n');
      const [ownerCode] = await keeperClosed;
      assert.equal(ownerCode, 0);
      keeper = undefined;
      await assert.rejects(run(sampler, [invocation, String(child.pid), started], { windowsHide: true }));
    } finally {
      if (launched) { launched.kill(); await launchedClosed; }
      if (keeper) { keeper.stdin.end('release\n'); await keeperClosed; }
      if (outside?.listening) await new Promise(ok => outside.close(ok));
      await removeTestProfile(profile);
    }
  });
}
