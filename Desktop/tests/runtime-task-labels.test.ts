import assert from 'node:assert/strict';
import test from 'node:test';
import { runtimeBlockerLabel, runtimeTaskDuration, runtimeTaskEvents, runtimeTaskLabel } from '../src/runtime-task-labels';
import type { RuntimeBlocker } from '../src/runtime-tasks';

test('runtime blocker labels distinguish unknown from active commands in both languages', () => {
  assert.match(runtimeBlockerLabel({ reason: 'unknown' }, 'zh'), /无法核验/);
  assert.match(runtimeBlockerLabel({ reason: 'unknown' }, 'en'), /could not be verified/);
  assert.match(runtimeBlockerLabel({ reason: 'command', count: 2 }, 'zh'), /后台命令.*2/);
  assert.match(runtimeBlockerLabel({ reason: 'command', count: 2 }, 'en'), /Background commands.*2/);
});

test('task labels, elapsed duration and lifecycle events are localized without claiming command output', () => {
  assert.equal(runtimeTaskLabel('Background command', 'zh'), '后台命令');
  assert.equal(runtimeTaskLabel('Background command', 'en'), 'Background command');
  assert.equal(runtimeTaskDuration(1000, 3662000, 'en'), '1h 1m 1s');
  assert.equal(runtimeTaskDuration(1000, 3662000, 'zh'), '1小时 1分 1秒');
  assert.match(runtimeTaskEvents('2026-12-18T00:00:00.000Z stop requested', 'zh')[0], /已请求停止/);
  assert.match(runtimeTaskEvents('2026-12-18T00:00:00.000Z exited', 'en')[0], /Exited/);
});

test('all defined blockers have localized labels without guessing a count', () => {
  const reasons: RuntimeBlocker['reason'][] = ['command', 'unknown', 'turn', 'agent', 'queue', 'goal', 'cron', 'remote', 'operation', 'failed', 'side-question'];
  for (const reason of reasons) {
    assert.ok(runtimeBlockerLabel({ reason }, 'zh'));
    assert.ok(runtimeBlockerLabel({ reason }, 'en'));
    assert.doesNotMatch(runtimeBlockerLabel({ reason }, 'en'), /\(0\)/);
  }
});
