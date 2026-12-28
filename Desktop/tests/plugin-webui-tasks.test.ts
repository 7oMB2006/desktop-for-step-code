import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PluginWebuiServices } from '../electron/plugin-webui-service';
import { webuiDirectories, webuiStorage } from '../electron/plugin-webui-storage';

test('managed storage refuses redirects, stale cleanup and untrusted instances', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-storage-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const instance = randomUUID();
  const { dataDirectory, cacheDirectory } = await webuiDirectories(root, instance);
  await assert.rejects(webuiStorage(root, '../', 'data', () => true), /invalid-path/);
  const file = join(dataDirectory, 'keep');
  await writeFile(file, 'safe');
  await assert.rejects(webuiStorage(root, instance, 'data', () => false), /stale/);
  let checks = 0;
  const late = join(dataDirectory, 'late');
  await assert.rejects(webuiStorage(root, instance, 'data', () => {
    if (++checks === 3) writeFileSync(late, 'new');
    return true;
  }), /ENOTEMPTY|EEXIST/);
  assert.equal(await readFile(late, 'utf8'), 'new');
  await writeFile(file, 'safe');
  await mkdir(join(cacheDirectory, ...Array(33).fill('d')), { recursive: true });
  await assert.rejects(webuiStorage(root, instance, 'cache'), /storage/);
  await webuiStorage(root, instance, 'cache', () => true);
  await mkdir(cacheDirectory);
  await symlink(dataDirectory, join(cacheDirectory, 'redirect'), 'junction');
  await assert.rejects(webuiStorage(root, instance, 'cache', () => true), /invalid-path/);
  assert.equal(await readFile(file, 'utf8'), 'safe');
});

test('managed tasks are owned, generation-bound and preserve the configured port', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-webui-tasks-')));
  const plugin = join(root, 'plugin');
  await mkdir(plugin);
  await writeFile(join(plugin, 'server.mjs'), await readFile(new URL('./fixtures/storage-webui.mjs', import.meta.url)));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const service = new PluginWebuiServices(root, process.execPath);
  const target = { id: 'test-plugin', instance: randomUUID(), fingerprint: 'a'.repeat(64),
    root: plugin, entry: 'server.mjs', port, storage: 'directories-v1' as const };
  try {
    assert.deepEqual(service.managedTasks(), []);
    await service.control(target, { ref: 'ref', action: 'start', port });
    const [first] = service.managedTasks();
    assert.deepEqual(Object.keys(first).sort(), ['pluginId', 'port', 'startedAt', 'taskId']);
    assert.equal(first.pluginId, target.id);
    assert.equal(first.port, port);
    assert.throws(() => service.assertUnused(target.id), /webui-in-use/);
    assert.throws(() => service.assertTask(first.taskId, { ...target, fingerprint: 'b'.repeat(64) }), /stale/);
    const icon = { kind: 'png' as const, dataUrl: 'data:image/png;base64,AA==' };
    await service.control({ ...target, icon }, { ref: 'ref', action: 'restart', port }, first.taskId);
    const [second] = service.managedTasks();
    assert.deepEqual(second.icon, icon);
    assert.notEqual(second.taskId, first.taskId);
    assert.throws(() => service.taskIdentity(first.taskId), /stale/);
    await assert.rejects(service.control(target, { ref: 'ref', action: 'stop' }, first.taskId), /stale/);
    assert.equal(service.managedTasks()[0].taskId, second.taskId);
    await service.control(target, { ref: 'ref', action: 'stop' }, second.taskId);
    assert.deepEqual(service.managedTasks(), []);
    const { dataDirectory } = await webuiDirectories(root, target.instance);
    assert.equal(await readFile(join(dataDirectory, 'visits'), 'utf8'), 'xx');
    assert.equal(await webuiStorage(root, target.instance, 'cache', () => true), 5);
    assert.equal(await webuiStorage(root, target.instance, 'cache'), 0);
    assert.equal(await webuiStorage(root, target.instance, 'data'), 2);
    assert.equal(await webuiStorage(root, randomUUID(), 'data'), 0);
    await webuiStorage(root, target.instance, 'data', () => true);
    assert.equal(await readFile(join(root, 'desktop-plugins/webui-managed', target.instance, 'profile/legacy'), 'utf8'), 'old');
    assert.equal((await service.control(target, { ref: 'ref', action: 'status' })).customPort, port);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
