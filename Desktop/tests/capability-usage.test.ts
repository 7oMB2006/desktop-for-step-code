import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SessionRuntimes, type SessionRuntime } from '../electron/session-runtimes';
import { assertPluginUnused } from '../electron/plugin-ownership';
import { ownershipStartup } from './plugin-ownership-fixture';

function fixture(...inventories: ({ name: string; status: string }[] | undefined)[]) {
  const pool = new SessionRuntimes(() => {});
  for (const mcp of inventories) {
    const worker = { id: randomUUID(), state: { sessionId: randomUUID() },
      status: 'connected', rpc: { request: async (type: string) => {
        assert.equal(type, 'desktop_startup');
        return read();
      } } } as unknown as SessionRuntime;
    const read = ownershipStartup(worker, () => mcp);
    pool.workers.set(worker.id, worker);
  }
  return pool;
}
test('plugin removal requires all resident sessions to release their own namespaced MCP services', async () => {
  for (const [status, reason] of [['connected', 'resource-in-use'], ['connecting', 'runtime-plugin-starting'],
    ['pending', 'runtime-plugin-starting'], ['failed', 'runtime-cleanup-unconfirmed'], ['unknown', 'runtime-ownership-unknown']])
    await assert.rejects(assertPluginUnused('example', fixture([{ name: 'example__tools', status }])), new RegExp(reason));
  await assertPluginUnused('example', fixture(
    [{ name: 'example__tools', status: 'disabled' }],
    [{ name: 'other__tools', status: 'connected' }, { name: 'example-two__tools', status: 'connected' }],
  ));
  await assertPluginUnused('example', fixture());
});
test('missing or failed runtime observation does not authorize deleting plugin files', async () => {
  await assert.rejects(assertPluginUnused('example', fixture(undefined)), /runtime-ownership-unknown/);
  const pool = fixture([]);
  pool.workers.values().next().value!.rpc.request = async () => { throw new Error('Unavailable'); };
  await assert.rejects(assertPluginUnused('example', pool), /runtime-ownership-unknown/);
});
