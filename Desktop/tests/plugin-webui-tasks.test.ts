import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PluginWebuiServices } from '../electron/plugin-webui-service';

test('managed tasks are owned, generation-bound and preserve the configured port', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-webui-tasks-')));
  const plugin = join(root, 'plugin');
  await mkdir(plugin);
  await writeFile(join(plugin, 'server.mjs'), `
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
process.once('disconnect', () => process.exit(0));
process.once('message', ({ instance, key }) => {
  const proof = (...fields) => createHmac('sha256', Buffer.from(key, 'base64url')).update(JSON.stringify(fields)).digest('base64url');
  createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    const issued = JSON.parse(body);
    if (issued.proof !== proof('local-ticket-v1', 'issue', instance, port, issued.nonce, issued.at)) return res.writeHead(403).end();
    const ticket = randomBytes(32).toString('base64url');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ ticket, proof: proof('local-ticket-v1', 'issued', issued.nonce, ticket) }));
  }).listen(port, '127.0.0.1', () => process.send({ type: 'dfsc-webui-ready', port }));
});
`);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const service = new PluginWebuiServices(root, process.execPath);
  const target = { id: 'test-plugin', instance: randomUUID(), fingerprint: 'a'.repeat(64),
    root: plugin, entry: 'server.mjs', port };
  try {
    assert.deepEqual(service.managedTasks(), []);
    await service.control(target, { ref: 'ref', action: 'start', port });
    const [first] = service.managedTasks();
    assert.deepEqual(Object.keys(first).sort(), ['pluginId', 'port', 'startedAt', 'taskId']);
    assert.equal(first.pluginId, target.id);
    assert.equal(first.port, port);
    assert.throws(() => service.assertTask(first.taskId, { ...target, fingerprint: 'b'.repeat(64) }), /stale/);
    await service.control(target, { ref: 'ref', action: 'restart', port }, first.taskId);
    const [second] = service.managedTasks();
    assert.notEqual(second.taskId, first.taskId);
    assert.throws(() => service.taskIdentity(first.taskId), /stale/);
    await assert.rejects(service.control(target, { ref: 'ref', action: 'stop' }, first.taskId), /stale/);
    assert.equal(service.managedTasks()[0].taskId, second.taskId);
    await service.control(target, { ref: 'ref', action: 'stop' }, second.taskId);
    assert.deepEqual(service.managedTasks(), []);
    assert.equal((await service.control(target, { ref: 'ref', action: 'status' })).customPort, port);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
