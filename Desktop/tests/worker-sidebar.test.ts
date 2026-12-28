import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkerRow } from '../src/worker-management';
import { projectWorkerRows, workerTitle } from '../src/worker-sidebar';

const row = (n: number): WorkerRow => ({ taskId: `task-${n}`, attemptId: `attempt-${n}`, createdAt: n,
  caller: 'Agent', project: 'demo', worker: 'explorer', cwd: 'D:\\Example', model: 'step-5',
  phase: 'running', accepted: false, stopping: false });

test('old authorization keeps history but only uncertain releases still require inspection', () => {
  const task: WorkerRow = { ...row(1), authorizationStale: true, phase: 'end_turn', control: 'frozen' };
  const index = { enabled: true, summaries: true, rows: [task] };
  assert.equal(projectWorkerRows(index, 'daily', '', '').pending, 0);
  assert.deepEqual(projectWorkerRows(index, 'external', '', '').rows, [task]);
  task.release = 'unknown';
  assert.equal(projectWorkerRows(index, 'daily', '', '').pending, 1);
});

test('readable worker titles preserve alias and receipt search without changing retention labels', () => {
  const task = { ...row(1), project: 'project-12' };
  const index = { enabled: true, summaries: true, rows: [task] };
  assert.equal(workerTitle(task, true), 'Agent · 代码探索 · Example');
  assert.equal(projectWorkerRows(index, 'external', '代码探索 project-12 task-1', '').rows.length, 1);
  assert.equal(task.label, undefined);
  const titled = { ...task, title: '排查 Windows CI 失败' };
  assert.equal(workerTitle(titled, true), titled.title);
  assert.equal(workerTitle({ ...task, topic: 'build' }, true), '构建 · Agent');
  assert.deepEqual(projectWorkerRows({ ...index, rows: [titled] }, 'daily', '失败 agent', '').rows, [titled]);
  assert.equal(projectWorkerRows({ ...index, rows: [titled] }, 'daily', '', titled.title).rows.length, 0);
});

test('trash hides only released tasks; restored tasks and uncertain exits stay visible', () => {
  const cleanup = { trashAt: 1, purgeAt: 2, requested: true };
  const complete = { ...row(1), phase: 'end_turn' as const, accepted: true, release: 'confirmed' as const };
  const index = { enabled: true, summaries: true, rows: [
    { ...complete, cleanup }, { ...complete, taskId: 'gone', purged: true },
    { ...complete, taskId: 'restored' }, { ...complete, taskId: 'unknown', release: 'unknown' as const, cleanup },
  ] };
  assert.deepEqual(projectWorkerRows(index, 'external', '', '').rows.map(r => r.taskId), ['unknown', 'restored']);
});

test('worker activity is globally bounded, review first and unaffected by hiding summaries', () => {
  const index = { enabled: true, summaries: true, rows: [
    { ...row(2), label: 'reference' }, row(4), { ...row(1), phase: 'unconfirmed' as const }, row(3),
    { ...row(5), phase: 'end_turn' as const, disposition: 'archive' as const },
  ] };
  const view = projectWorkerRows(index, 'daily', '', '');
  assert.deepEqual(view.rows.map(r => r.taskId), ['task-1', 'task-4', 'task-3']);
  assert.equal(view.active, 4);
  assert.deepEqual(projectWorkerRows({ ...index, summaries: false }, 'daily', '', ''), { active: 4, pending: 1, rows: [] });
  assert.equal(projectWorkerRows(index, 'external', 'agent D:/example task-2', '').rows.length, 1);
  assert.equal(projectWorkerRows(index, 'external', '', 'user-label').rows.length, 0);
  assert.equal(projectWorkerRows(index, 'external', 'agent', 'reference').rows.length, 1);
  assert.equal(projectWorkerRows(index, 'external', 'task-4', 'reference').rows.length, 0);
  assert.equal(projectWorkerRows(index, 'all', '', '').rows.length, 4);
});
