import assert from 'node:assert/strict';
import test from 'node:test';
import { sameManagedService, type ManagedRuntimeService } from '../src/runtime-tasks';

test('service confirmations match only the same plugin service generation', () => {
  const service: ManagedRuntimeService = { taskId: 'task-a', pluginId: 'plugin-a', startedAt: 100, port: 3210 };
  assert.equal(sameManagedService(service, { ...service }), true);
  for (const changed of [
    { taskId: 'task-b' },
    { pluginId: 'plugin-b' },
    { startedAt: 101 },
    { port: 3211 },
  ]) {
    assert.equal(sameManagedService(service, { ...service, ...changed }), false);
  }
});
